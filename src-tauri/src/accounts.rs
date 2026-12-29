//! Claude accounts in the app: adding one, signing in, putting a pane on one,
//! and how much of each account's limits is used.
//!
//! Where accounts live and what they share is `amux_core::accounts`. This side
//! runs `claude` for it (`auth status`, `auth logout`, a usage question), each
//! time as a short-lived process started on the account in question. Signing in
//! is `claude auth login` in a pane, by the person, in Anthropic's own flow:
//! amux never opens an added account's credentials.
//!
//! Nothing here switches an account by itself. A pane changes accounts when the
//! person picks one, and an account out of quota only leads to a card that
//! offers the others (`ChatView.svelte`).

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use amux_core::accounts::{command_env, knows_shell, ready, Env, Login, Registry, Store, CONFIG_DIR};
use amux_core::pane::Pane;
use amux_core::session::{claude_transcript_exists, ResumePrefs};
use amux_core::usage::{self, Usage};
use amux_core::Engine;
use amux_protocol::{env_keys, PaneId, WorkspaceId};
use serde::Serialize;
use serde_json::Value;
use tauri::State;

use crate::chat::{at_prompt, find_claude, no_window, signal, SESSION_IDENTITY_ENV};
use crate::{handoff, named, subagents};

/// A helper `claude` that has not finished by then is ended. They take 0.1 to
/// 1.5 s; signing out waits for the network.
const HELPER_WITHIN: Duration = Duration::from_secs(20);
/// Usage asked for this recently (seconds) is not asked for again.
const FRESH: i64 = 60;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn store() -> Result<Store, String> {
    Store::open().ok_or_else(|| "이 운영체제에서는 Claude 계정을 여러 개 쓸 수 없습니다".into())
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(err)?
}

// ---- starting a pane's Claude -------------------------------------------------

/// What the account a pane is on adds to starting `claude` there.
#[derive(Debug, Default)]
pub(crate) struct Launch {
    pub env: Env,
    pub args: Vec<String>,
}

/// How `launch` says no to a conversation another account started; the account
/// follows (see `Store::other_starter`). The page turns it into a card that
/// asks (`chat.svelte.ts`).
const OTHER_ACCOUNT: &str = "other-account:";

/// `resume` is the conversation the process will carry on, if any. Its whole
/// history goes to the account it runs on, so one that another account started
/// is carried on only once the person has said so.
pub(crate) fn launch(
    account: Option<&str>,
    resume: Option<&str>,
    cwd: Option<&Path>,
    claude: &Path,
) -> Result<Launch, String> {
    let mut launch = Launch::default();
    let Some(store) = Store::open() else { return Ok(launch) };
    if let Some(id) = account {
        launch.env = ready(id).map_err(|e| format!("이 칸에 고른 Claude 계정을 쓸 수 없습니다: {e}"))?;
        if let Some(settings) = cwd.and_then(|cwd| store.memory_settings(cwd)) {
            launch.args.extend(["--settings".into(), settings]);
        }
    }
    let Some(session) = resume else { return Ok(launch) };
    let registry = store.load();
    // A list that will not open does not say that there is only one account.
    let several = registry.as_ref().map_or(true, Registry::several);
    let registry = registry.unwrap_or_default();
    if store.was_moved(&registry, session, account) {
        // The person said yes to this one, here, when they moved it. `claude
        // -p` wants to be told so; with stream-json input it does not look yet
        // (2.1.358), and the flag does no harm there.
        if knows_account_switch(claude) {
            launch.args.push("--allow-account-switch".into());
        }
    } else if several {
        let transcript = subagents::claude_home().and_then(|home| named::transcript(&home, session));
        if let Some(by) = transcript.and_then(|t| store.other_starter(&registry, &t, account)) {
            return Err(format!("{OTHER_ACCOUNT}{by}"));
        }
    }
    Ok(launch)
}

/// The flag came with Claude Code 2.1.341. An older one stops at a flag it
/// does not know.
fn knows_account_switch(claude: &Path) -> bool {
    type Seen = (PathBuf, Option<SystemTime>, bool);
    static SEEN: Mutex<Option<Seen>> = Mutex::new(None);
    // The installer moves a link to the new version; npm rewrites the file.
    let path = std::fs::canonicalize(claude).unwrap_or_else(|_| claude.to_path_buf());
    let written = std::fs::metadata(&path).and_then(|m| m.modified()).ok();
    let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((p, w, knows)) = &*seen {
        if *p == path && *w == written {
            return *knows;
        }
    }
    let mut cmd = Command::new(&path);
    let out = no_window(&mut cmd).arg("--version").stdin(Stdio::null()).output();
    let knows = out.is_ok_and(|o| version(&String::from_utf8_lossy(&o.stdout)) >= Some([2, 1, 341]));
    *seen = Some((path, written, knows));
    knows
}

/// `2.1.358 (Claude Code)`
fn version(text: &str) -> Option<[u32; 3]> {
    let mut parts = text.split_whitespace().next()?.split('.').map(|p| p.parse().ok());
    Some([parts.next()??, parts.next()??, parts.next()??])
}

// ---- asking claude about an account ---------------------------------------------

/// `claude` for amux's own questions about an account. It is no pane's Claude,
/// so the person's hooks, which load here too, must not find one to report to.
fn helper(account: Option<&str>, args: &[&str]) -> Result<Command, String> {
    let mut cmd = Command::new(find_claude().ok_or("claude 실행 파일을 찾지 못했습니다")?);
    no_window(&mut cmd).args(args).current_dir(std::env::temp_dir());
    for key in SESSION_IDENTITY_ENV.iter().chain(&[env_keys::PANE_ID, env_keys::WORKSPACE_ID]) {
        cmd.env_remove(key);
    }
    cmd.env(env_keys::SOCKET, "/nonexistent/amux.sock");
    for (key, value) in account.map(ready).transpose().map_err(err)?.into_iter().flatten() {
        match value {
            Some(value) => cmd.env(key, value),
            None => cmd.env_remove(key),
        };
    }
    Ok(cmd)
}

/// Run a helper to its end and return the lines it printed. Its input stays
/// open until it prints a line `answered` recognises: Claude Code takes the end
/// of input as "leave".
fn ask(mut cmd: Command, input: &str, answered: impl Fn(&str) -> bool) -> Result<Vec<String>, String> {
    let mut child =
        cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().map_err(err)?;
    let mut stdin = child.stdin.take().filter(|_| !input.is_empty());
    let stdout = child.stdout.take().ok_or("stdout 없음")?;
    let pid = child.id();
    let (finished, running) = mpsc::channel::<()>();
    std::thread::spawn(move || {
        if running.recv_timeout(HELPER_WITHIN) == Err(mpsc::RecvTimeoutError::Timeout) {
            signal(pid, true);
        }
    });
    if let Some(stdin) = &mut stdin {
        let _ = stdin.write_all(input.as_bytes()).and_then(|()| stdin.flush());
    }
    let mut lines = Vec::new();
    for line in BufReader::new(stdout).lines().map_while(Result::ok) {
        if answered(&line) {
            stdin = None;
        }
        lines.push(line);
    }
    drop(stdin);
    let _ = child.wait();
    drop(finished);
    Ok(lines)
}

/// Who an account is signed in as; `None` when it is not.
fn login_of(account: Option<&str>) -> Result<Option<Login>, String> {
    let lines = ask(helper(account, &["auth", "status", "--json"])?, "", |_| false)?;
    parse_login(&lines.join("\n"))
}

fn parse_login(text: &str) -> Result<Option<Login>, String> {
    let status: Value = serde_json::from_str(text).map_err(|_| "로그인 상태를 읽지 못했습니다")?;
    if status["loggedIn"] != true {
        return Ok(None);
    }
    let text = |key: &str| status[key].as_str().unwrap_or("").to_owned();
    let plan = Some(text("planTier")).filter(|t| !t.is_empty()).unwrap_or_else(|| text("subscriptionType"));
    // "max_20x" as a person would write it
    let mut plan = plan.replace('_', " ");
    if let Some(first) = plan.get_mut(..1) {
        first.make_ascii_uppercase();
    }
    Ok(Some(Login { email: text("email"), org: text("orgName"), plan }))
}

const USAGE_QUESTION: &str =
    "{\"type\":\"control_request\",\"request_id\":\"usage\",\"request\":{\"subtype\":\"get_usage\",\"skip_behaviors\":true}}\n";

/// The account's limits, from Claude Code itself: no model call, and it renews
/// its own login when that is due, which amux must not do. The person's
/// settings stay loaded (see `SHARED_DIRS` on why an account must never run
/// without them), only their hooks are off.
fn usage_of(account: Option<&str>) -> Result<Usage, String> {
    let cmd = helper(
        account,
        &[
            "-p",
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--verbose",
            "--no-session-persistence",
            "--strict-mcp-config",
            "--settings",
            r#"{"disableAllHooks":true}"#,
        ],
    )?;
    let is_answer = |line: &str| line.contains("\"control_response\"");
    let lines = ask(cmd, USAGE_QUESTION, is_answer)?;
    parse_usage(lines.iter().find(|l| is_answer(l)).map_or("", String::as_str))
}

fn parse_usage(line: &str) -> Result<Usage, String> {
    let answer: Value = serde_json::from_str(line).map_err(|_| "사용량을 받지 못했습니다")?;
    let limits = &answer["response"]["response"]["rate_limits"];
    if !limits.is_object() {
        return Err("이 계정의 사용량이 없습니다".into());
    }
    usage::parse(&limits.to_string(), now()).map_err(err)
}

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs() as i64)
}

/// Bring the added accounts' usage files up to date. (The main account's is
/// kept by `amux_core::usage`.)
fn refresh_usage(store: &Store) {
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
    let _one = ONE_AT_A_TIME.lock();
    let Ok(registry) = store.load() else { return };
    std::thread::scope(|scope| {
        for account in registry.accounts.iter().filter(|a| a.login.is_some()) {
            let file = store.usage_file(&account.id);
            if usage::read(&file).is_some_and(|u| now() - u.fetched_at < FRESH) {
                continue;
            }
            scope.spawn(move || {
                let done = usage_of(Some(&account.id)).and_then(|u| usage::write(&file, &u).map_err(err));
                if let Err(e) = done {
                    tracing::warn!("claude usage of account {}: {e}", account.id);
                }
            });
        }
    });
}

/// Ask on the same schedule as for the main account. Without added accounts
/// this starts no process.
pub fn start_usage_poller() {
    let Some(store) = Store::open() else { return };
    std::thread::Builder::new()
        .name("claude-usage-accounts".into())
        .spawn(move || loop {
            refresh_usage(&store);
            std::thread::sleep(usage::POLL_EVERY);
        })
        .expect("spawn claude account usage poller");
}

// ---- the list ------------------------------------------------------------------

#[derive(Debug, Serialize)]
pub struct AccountView {
    /// `None` is the person's own login, which amux did not add.
    id: Option<String>,
    name: String,
    /// One of `amux_core::accounts::COLORS`.
    color: String,
    login: Option<Login>,
    usage: Option<Usage>,
    /// Another account in the list with the very same login. Switching between
    /// the two changes nothing.
    same_as: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct AccountsState {
    /// False where accounts do not work (Windows): the page hides them.
    supported: bool,
    accounts: Vec<AccountView>,
    default: Option<String>,
    /// `from>to` pairs already agreed to; the main account is `main`.
    approved: Vec<String>,
}

fn state() -> Result<AccountsState, String> {
    let Some(store) = Store::open() else {
        return Ok(AccountsState { supported: false, accounts: Vec::new(), default: None, approved: Vec::new() });
    };
    let registry = store.load().map_err(|e| format!("Claude 계정 목록(accounts.json)을 읽지 못했습니다: {e}"))?;
    let mut accounts = vec![AccountView {
        id: None,
        name: registry.main_name.clone().unwrap_or_else(|| "기본".into()),
        color: registry.main_color.clone(),
        login: registry.main_login.clone(),
        usage: usage::usage_path().and_then(|p| usage::read(&p)),
        same_as: None,
    }];
    for account in &registry.accounts {
        let same = |other: &&AccountView| other.login.is_some() && signed_in_as(&other.login) == signed_in_as(&account.login);
        accounts.push(AccountView {
            id: Some(account.id.clone()),
            name: account.name.clone(),
            color: account.color.clone(),
            login: account.login.clone(),
            usage: usage::read(&store.usage_file(&account.id)),
            same_as: accounts.iter().find(same).map(|other| other.name.clone()),
        });
    }
    let (default, approved) = (registry.default_account(), store.agreed(&registry));
    Ok(AccountsState { supported: true, accounts, default, approved })
}

/// One person may be in several organizations with one address, each with
/// limits of its own.
fn signed_in_as(login: &Option<Login>) -> Option<(&str, &str)> {
    login.as_ref().map(|l| (l.email.as_str(), l.org.as_str()))
}

#[tauri::command]
pub async fn accounts_state() -> Result<AccountsState, String> {
    blocking(state).await
}

/// Ask Claude Code who the account is signed in as, and remember it.
#[tauri::command]
pub async fn accounts_check(account: Option<String>) -> Result<AccountsState, String> {
    blocking(move || {
        let login = login_of(account.as_deref())?;
        store()?.set_login(account.as_deref(), login).map_err(err)?;
        state()
    })
    .await
}

/// The list with usage no older than a minute, for a menu that is being looked at.
#[tauri::command]
pub async fn accounts_usage() -> Result<AccountsState, String> {
    blocking(|| {
        refresh_usage(&store()?);
        state()
    })
    .await
}

#[tauri::command]
pub async fn accounts_add(name: String, color: String) -> Result<String, String> {
    blocking(move || {
        if name.trim().is_empty() {
            return Err("닉네임을 적어 주세요".into());
        }
        let store = store()?;
        let id = store.add(&name).map_err(err)?.id;
        // It is in the list now. A colour that cannot be saved is no reason to
        // say it was not added: it has one of its own.
        let _ = store.set_color(Some(&id), &color);
        Ok(id)
    })
    .await
}

#[tauri::command]
pub async fn accounts_set_color(account: Option<String>, color: String) -> Result<AccountsState, String> {
    blocking(move || {
        store()?.set_color(account.as_deref(), &color).map_err(err)?;
        state()
    })
    .await
}

#[tauri::command]
pub async fn accounts_rename(account: Option<String>, name: String) -> Result<AccountsState, String> {
    blocking(move || {
        store()?.rename(account.as_deref(), &name).map_err(err)?;
        state()
    })
    .await
}

#[tauri::command]
pub async fn accounts_set_default(
    engine: State<'_, Arc<Engine>>,
    account: Option<String>,
) -> Result<AccountsState, String> {
    let engine = Arc::clone(engine.inner());
    blocking(move || {
        store()?.set_default(account.as_deref()).map_err(err)?;
        let state = state()?;
        engine.set_default_account(state.default.clone());
        Ok(state)
    })
    .await
}

/// New workspaces go on the default account from the start.
pub fn load_default(engine: &Engine) {
    match Store::open().map(|s| s.load()) {
        Some(Ok(registry)) => engine.set_default_account(registry.default_account()),
        Some(Err(e)) => tracing::warn!("claude accounts: {e}"),
        None => {}
    }
}

/// Open a tab on the account and type `claude auth login` there. The person
/// does the rest, in the browser that opens.
#[tauri::command]
pub async fn accounts_login(
    engine: State<'_, Arc<Engine>>,
    account: String,
    workspace: Option<WorkspaceId>,
    cols: u16,
    rows: u16,
) -> Result<PaneId, String> {
    let engine = Arc::clone(engine.inner());
    blocking(move || {
        // The folder is named on the line itself, although the shell has it
        // already: startup files that set one of their own would sign in there,
        // over the person's own login.
        let mut env = ready(&account).map_err(err)?;
        env.retain(|(key, _)| *key == CONFIG_DIR);
        let line = format!("{} claude auth login\r", command_env(&env));
        // The dot before the title says which account. Its name stays out of the
        // sidebar: people call an account by its email address too.
        let title = Some("Claude 로그인".to_owned());
        let on = Some(account);
        let pane = match workspace {
            Some(ws) => engine.new_tab_on(on, ws, title, cols, rows).map(|(_, pane)| pane),
            None => engine
                .create_workspace_on(on, Some("Claude 계정".into()), title, None, cols, rows)
                .map(|(_, _, pane)| pane),
        }
        .map_err(err)?;
        // A shell still reading its startup files swallows what is typed.
        let opened = engine.pane(pane).map_err(err)?;
        let deadline = Instant::now() + Duration::from_secs(5);
        while !opened.has_output() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(50));
        }
        engine.write_pane(pane, line.as_bytes()).map_err(err)?;
        Ok(pane)
    })
    .await
}

/// Sign the account out and forget it. The second answer is whether Anthropic
/// knows that it was signed out.
#[tauri::command]
pub async fn accounts_remove(
    engine: State<'_, Arc<Engine>>,
    account: String,
) -> Result<(AccountsState, bool), String> {
    let engine = Arc::clone(engine.inner());
    blocking(move || {
        let used = engine.panes_on_account(&account);
        if used > 0 {
            return Err(format!("이 계정을 쓰는 칸이 {used}개 있습니다. 다른 계정으로 바꾸거나 닫은 뒤에 지우세요."));
        }
        let store = store()?;
        store.drop_consents(&account).map_err(err)?;
        let said = ask(helper(Some(&account), &["auth", "logout"])?, "", |_| false)?;
        store.remove(&account).map_err(err)?;
        load_default(&engine);
        Ok((state()?, revoked(&said)))
    })
    .await
}

/// Without a network `claude auth logout` still ends well, and says where the
/// login can be revoked by hand. One that had to be ended said nothing.
fn revoked(said: &[String]) -> bool {
    !said.is_empty() && !said.iter().any(|line| line.contains("claude.ai/settings"))
}

// ---- switching a pane -----------------------------------------------------------

/// Put a chat's pane on another account. `session` is the conversation that
/// comes along: the person agreed to that on the page. The page starts the chat
/// again afterwards (`chat_start` asks for the pane's account).
#[tauri::command]
pub async fn chat_account(
    engine: State<'_, Arc<Engine>>,
    pane: PaneId,
    account: Option<String>,
    session: Option<String>,
) -> Result<(), String> {
    let engine = Arc::clone(engine.inner());
    blocking(move || {
        let p = engine.pane(pane).map_err(err)?;
        let from = p.claude_account.lock().clone();
        if session.is_some() {
            store()?.record_move(session.as_deref(), from.as_deref(), account.as_deref()).map_err(err)?;
        }
        engine.set_pane_account(pane, account).map_err(err)?;
        // The shell under the chat goes along, so that a `claude` typed there
        // by hand later runs on the account the pane shows.
        if at_prompt(&p) {
            engine.type_claude(pane, "").map_err(err)?;
        }
        Ok(())
    })
    .await
}

/// Put a terminal pane on another account. With `session`, the Claude running
/// there ends (only while it waits for input) and carries on on the new
/// account; without one, the shell alone changes over. Nothing is touched
/// unless the pane's own shell is, or will be, at its prompt.
#[tauri::command]
pub async fn term_account(
    engine: State<'_, Arc<Engine>>,
    pane: PaneId,
    account: Option<String>,
    session: Option<String>,
) -> Result<(), String> {
    let engine = Arc::clone(engine.inner());
    blocking(move || {
        let p = engine.pane(pane).map_err(err)?;
        let from = p.claude_account.lock().clone();
        // Whatever can be wrong has to show before Claude is ended for this.
        account.as_deref().map(ready).transpose().map_err(err)?;
        if !knows_shell() {
            return Err("이 터미널의 셸은 계정을 바꿀 수 없습니다 (sh, bash, zsh, ksh, fish 만 됩니다).".into());
        }
        let Some(session) = session else {
            return change_over(&engine, &p, account, "");
        };
        let home = subagents::claude_home().ok_or("홈 폴더를 찾지 못했습니다")?;
        let shell = p.child_pid().ok_or("이 칸의 셸을 찾지 못했습니다")?;
        // Started from another program (a second shell, say), it leaves that
        // one at the prompt, and what is typed goes there.
        if p.shell_pid().and_then(subagents::parent_of) != Some(shell) {
            return Err("Claude 가 이 터미널의 셸이 아니라 그 안에서 연 다른 프로그램에서 돌고 있습니다. Claude 와 그 프로그램을 끝낸 뒤에 다시 고르세요.".into());
        }
        store()?.record_move(Some(&session), from.as_deref(), account.as_deref()).map_err(err)?;
        let keys = |bytes: &[u8]| {
            let _ = engine.write_pane(pane, bytes);
        };
        handoff::end_claude(&home, &pane.to_string(), shell, &session, Duration::from_secs(5), &keys)?;
        wait_for_prompt(&p);
        let saved = claude_transcript_exists(&session);
        // Without one it was open, but nothing had been said.
        let command = if saved { ResumePrefs::default().resume_command(&session) } else { "claude".into() };
        change_over(&engine, &p, account, &command).map_err(|e| match saved {
            true => format!("{e} Claude 는 이미 끝났고 대화는 저장되어 있습니다. claude --resume {session} 으로 이어 갈 수 있습니다."),
            false => e,
        })
    })
    .await
}

/// Bring the shell in a terminal pane to `account` and run `command` there.
fn change_over(engine: &Engine, pane: &Pane, account: Option<String>, command: &str) -> Result<(), String> {
    if !at_prompt(pane) {
        return Err("이 터미널에서 다른 프로그램이 돌고 있습니다. 끝난 뒤에 다시 고르세요.".into());
    }
    engine.set_pane_account(pane.id, account).map_err(err)?;
    engine.type_claude(pane.id, command).map_err(err)
}

/// The shell takes the terminal back a moment after its program is gone.
fn wait_for_prompt(pane: &Pane) {
    let deadline = Instant::now() + Duration::from_secs(3);
    while !at_prompt(pane) && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(50));
    }
    // And draws its prompt.
    std::thread::sleep(Duration::from_millis(150));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_compare_as_numbers() {
        assert_eq!(version("2.1.358 (Claude Code)"), Some([2, 1, 358]));
        assert!(version("2.1.99 (Claude Code)") < Some([2, 1, 341]));
        assert!(version("2.10.0") > Some([2, 1, 341]));
        assert_eq!(version("no version here"), None);
        assert!(version("").is_none_or(|_| false), "an unknown version gets no flag");
    }

    /// Trimmed from `claude auth status --json` (2.1.358).
    #[test]
    fn a_login_is_read_from_the_status() {
        let status = r#"{ "loggedIn": true, "authMethod": "claude.ai", "email": "b@example.com",
            "orgName": "Org B", "subscriptionType": "max", "planTier": "max_20x" }"#;
        let login = parse_login(status).unwrap().unwrap();
        assert_eq!(login, Login { email: "b@example.com".into(), org: "Org B".into(), plan: "Max 20x".into() });
        let pro = parse_login(r#"{"loggedIn":true,"email":"b@example.com","subscriptionType":"pro"}"#).unwrap().unwrap();
        assert_eq!((pro.plan.as_str(), pro.org.as_str()), ("Pro", ""));
        assert_eq!(parse_login(r#"{"loggedIn":false,"authMethod":"none"}"#).unwrap(), None);
        assert!(parse_login("").is_err(), "no answer is not the same as signed out");
    }

    /// What `claude auth logout` prints (2.1.358), all with exit code 0.
    #[test]
    fn a_sign_out_nobody_confirmed_is_noticed() {
        let said = |line: &str| revoked(&[line.to_owned()]);
        assert!(said("Successfully logged out from your Anthropic account."), "nobody signed in says so too");
        assert!(!said("Logged out on this computer, but Anthropic didn't confirm the login was revoked. It may still work until you revoke it at https://claude.ai/settings/claude-code"));
        assert!(!revoked(&[]), "ended before it was done");
    }

    #[test]
    fn usage_is_read_from_the_control_response() {
        let line = r#"{"type":"control_response","response":{"subtype":"success","request_id":"usage","response":{
            "subscription_type":"max","rate_limits_available":true,"rate_limits":{
            "five_hour":{"utilization":12,"resets_at":"2026-12-29T09:00:00Z"},
            "seven_day":{"utilization":35.5,"resets_at":"2027-01-02T00:00:00Z"}}}}}"#;
        let usage = parse_usage(line).unwrap();
        assert_eq!(usage.five_hour.unwrap().used_percentage, 12.0);
        assert_eq!(usage.seven_day.unwrap().used_percentage, 35.5);
        assert!(parse_usage(r#"{"response":{"response":{"rate_limits":null}}}"#).is_err());
        assert!(parse_usage("").is_err());
    }

    /// Needs Claude Code signed in with a subscription on this machine; asks it
    /// about the person's own login. No model call. Run by hand after a Claude
    /// Code update: `cargo test -p amux-app -- --ignored real_claude_knows`.
    #[test]
    #[ignore]
    fn the_real_claude_knows_its_login_and_usage() {
        let login = login_of(None).unwrap().expect("signed in");
        assert!(login.email.contains('@') && !login.plan.is_empty());
        let usage = usage_of(None).unwrap();
        // Not every plan has both (one had no 5-hour limit on 2026-12-29).
        assert!(usage.five_hour.is_some() || usage.seven_day.is_some());
    }
}
