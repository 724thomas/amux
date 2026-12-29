//! A new chat's conversation begins in Claude Code's own terminal UI, named.
//!
//! `claude --resume` lists only conversations that began interactively: one
//! started by `claude -p` (every chat) never shows there, `--name` or not,
//! though `claude --resume <name>` still finds it. One that began in the
//! terminal UI stays listed even when `-p` carries it on. And the UI writes
//! nothing to disk until something happens in it, a typed `/rename` included
//! (seen on Claude Code 2.1.337, 2026-12-07).
//!
//! So before the first message of a new chat conversation (not when the chat
//! opens: one closed without a message should leave nothing in that list),
//! this runs Claude Code in a pseudo terminal nobody sees, under a session id
//! chosen here, types `/rename <workspace>/<tab>`, waits until the transcript
//! holds the title, and quits it; the chat then carries on that session in a
//! fresh process. Anything unexpected on the way (no trust for the folder, a
//! dialog instead of the prompt, no echo) ends it with nothing returned, and
//! the chat keeps the process it started with `--name`. Once Enter has gone
//! out, a transcript on disk is enough (the title may land late), so the
//! session is never left behind unused.
//!
//! Typing into a UI is only safe where the keys cannot pick something: the
//! trust prompt and other dialogs choose their highlighted option on Enter,
//! and a digit in the name could pick a numbered one. So every check looks
//! at the screen as it is now (a terminal emulator follows the output, not a
//! log of everything ever drawn), the prompt is checked again right before
//! typing, and Enter goes out only after the composer shows the command.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use amux_core::accounts::{main_config_file, Store};
use amux_core::term_state::TermState;
use amux_core::Engine;
use amux_protocol::{env_keys, PaneId};
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use serde_json::Value;
use tauri::State;

use crate::accounts::{self, Launch};
use crate::chat::{chat_cwd, find_claude, SESSION_IDENTITY_ENV};
use crate::subagents::{claude_home, find_project};

/// Until the prompt is up (it took 0.3 to 0.7 s in trials).
const READY_WITHIN: Duration = Duration::from_secs(15);
/// From typing `/rename …` to seeing it on screen.
const ECHO_WITHIN: Duration = Duration::from_secs(3);
/// From Enter to the title in the transcript (it took 0.1 s in trials).
const TITLE_WITHIN: Duration = Duration::from_secs(8);
const POLL: Duration = Duration::from_millis(100);

/// Start a named conversation for `pane`'s chat. Returns its session id, or
/// `None` when the chat should start one itself (see the module notes).
#[tauri::command]
pub async fn chat_named_session(
    engine: State<'_, Arc<Engine>>,
    pane: PaneId,
    name: String,
) -> Result<Option<String>, String> {
    let name = clean_name(&name);
    if name.is_empty() {
        return Ok(None);
    }
    let Some(cwd) = chat_cwd(engine.inner(), pane)? else {
        return Ok(None);
    };
    let (Some(home), Some(claude)) = (claude_home(), find_claude()) else {
        return Ok(None);
    };
    let account = engine.pane(pane).map_err(|e| e.to_string())?.claude_account.lock().clone();
    // Also brings the account's settings file up to what the person trusted.
    let launch = accounts::launch(account.as_deref(), None, Some(&cwd), &claude)?;
    let config = match &account {
        Some(id) => Store::open().map(|s| s.config_file(id)),
        None => main_config_file(),
    };
    if !config.is_some_and(|file| trusted(&read_json(&file), &cwd)) {
        tracing::info!("named chat: {} is not a trusted folder; starting the chat unnamed in the list", cwd.display());
        return Ok(None);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let found = start_named(&claude, &cwd, &home, &name, launch);
        if found.is_none() {
            tracing::info!("named chat: no named conversation for {}; the chat starts its own", cwd.display());
        }
        found
    })
    .await
    .map_err(|e| e.to_string())
}

/// What goes after `/rename `: one line, no control characters (a newline
/// would send it early), not absurdly long.
fn clean_name(name: &str) -> String {
    let one_line: String = name.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    one_line.trim().chars().take(120).collect()
}

fn read_json(path: &Path) -> Value {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(Value::Null)
}

/// Whether the person accepted the trust prompt for `cwd` or a folder above it
/// (Claude Code asks once per folder tree). Without that the UI opens on the
/// prompt, which this must never answer for them.
fn trusted(config: &Value, cwd: &Path) -> bool {
    let Some(projects) = config.get("projects").and_then(Value::as_object) else {
        return false;
    };
    cwd.ancestors().any(|dir| {
        projects
            .get(dir.to_string_lossy().as_ref())
            .and_then(|p| p.get("hasTrustDialogAccepted"))
            .and_then(Value::as_bool)
            == Some(true)
    })
}

/// What follows the prompt mark on each screen line that has one.
fn after_mark(screen: &str) -> impl Iterator<Item = &str> {
    screen.lines().filter_map(|l| l.split_once('\u{276f}').map(|(_, rest)| rest.trim_start()))
}

/// The mark alone on its line between two full rules: the composer without a
/// placeholder. Claude Code draws it so for an account that has not fetched
/// its feature flags yet (seen on 2.1.358, 2026-12-29), which is what an
/// account just added to amux is. No dialog has an empty line at its cursor.
fn bare_composer(screen: &str) -> bool {
    let rule = |l: &str| l.trim().chars().count() >= 20 && l.trim().chars().all(|c| c == '\u{2500}');
    let lines: Vec<&str> = screen.lines().collect();
    lines.windows(3).any(|w| rule(w[0]) && w[1].trim() == "\u{276f}" && rule(w[2]))
}

/// The composer is up and empty: its placeholder (`Try "…"`) shows on the
/// prompt mark's line, or nothing does (`bare_composer`). The mark alone is
/// not enough, the numbered dialogs use it as their cursor, so a mark on a
/// numbered choice (`❯ 1. Yes`) anywhere on the screen means a dialog is up.
/// `Err` when the trust prompt is up (only a way to give up early: nothing is
/// typed there anyway). Not just "trust": the welcome box shows the folder's
/// path, which may contain it.
fn prompt_ready(screen: &str) -> Result<bool, ()> {
    let lower = screen.to_lowercase();
    if ["do you trust", "trust the files", "trust this folder"].iter().any(|t| lower.contains(t)) {
        return Err(());
    }
    let numbered = |rest: &str| {
        let digits = rest.chars().take_while(char::is_ascii_digit).count();
        digits > 0 && rest[digits..].starts_with('.')
    };
    if after_mark(screen).any(numbered) {
        return Ok(false);
    }
    Ok(after_mark(screen).any(|rest| rest.contains("Try \"")) || bare_composer(screen))
}

/// The composer shows the typed command.
fn echoed(screen: &str) -> bool {
    after_mark(screen).any(|rest| rest.starts_with("/rename"))
}

/// The transcript of `session`, if Claude Code wrote one.
pub(crate) fn transcript(home: &Path, session: &str) -> Option<PathBuf> {
    find_project(home, session)
        .map(|dir| dir.join(format!("{session}.jsonl")))
        .filter(|f| f.is_file())
}

/// The transcript of `session` records a title (`/rename` landed).
fn titled(home: &Path, session: &str) -> bool {
    transcript(home, session)
        .and_then(|f| std::fs::read_to_string(f).ok())
        .is_some_and(|t| t.lines().any(|l| l.contains("\"type\":\"custom-title\"")))
}

/// How many cursor position queries (`ESC [ 6 n`) `chunk` completes. `tail`
/// carries the last bytes of the previous chunk, so a query split across
/// two reads still counts once.
fn cursor_queries(tail: &mut Vec<u8>, chunk: &[u8]) -> usize {
    const QUERY: &[u8] = b"\x1b[6n";
    let mut seen = std::mem::take(tail);
    seen.extend_from_slice(chunk);
    let n = seen.windows(QUERY.len()).filter(|w| *w == QUERY).count();
    // Fewer bytes than a whole query, so none is counted twice.
    *tail = seen[seen.len().saturating_sub(QUERY.len() - 1)..].to_vec();
    n
}

/// Poll `check` until it gives an answer or `within` runs out.
fn wait_for<T>(within: Duration, mut check: impl FnMut() -> Option<T>) -> Option<T> {
    let end = Instant::now() + within;
    loop {
        if let Some(v) = check() {
            return Some(v);
        }
        if Instant::now() >= end {
            return None;
        }
        std::thread::sleep(POLL);
    }
}

type Writer = Arc<Mutex<Box<dyn Write + Send>>>;

fn send(writer: &Writer, bytes: &[u8]) {
    if let Ok(mut w) = writer.lock() {
        let _ = w.write_all(bytes);
        let _ = w.flush();
    }
}

fn start_named(claude: &Path, cwd: &Path, home: &Path, name: &str, launch: Launch) -> Option<String> {
    let session = uuid::Uuid::new_v4().to_string();
    let pty = native_pty_system()
        .openpty(PtySize { rows: 40, cols: 120, pixel_width: 0, pixel_height: 0 })
        .ok()?;
    let mut cmd = CommandBuilder::new(claude);
    cmd.args(["--session-id", session.as_str()]);
    cmd.args(launch.args);
    cmd.cwd(cwd);
    for key in SESSION_IDENTITY_ENV {
        cmd.env_remove(key);
    }
    for (key, value) in launch.env {
        match value {
            Some(value) => cmd.env(key, value),
            None => cmd.env_remove(key),
        }
    }
    // The person's hooks load here too: keep them off every pane (this is not
    // a pane's Claude) and off the live amux.
    cmd.env_remove(env_keys::PANE_ID);
    cmd.env_remove(env_keys::WORKSPACE_ID);
    cmd.env(env_keys::SOCKET, "/nonexistent/amux.sock");
    cmd.env("TERM", "xterm-256color");
    let mut child = pty.slave.spawn_command(cmd).ok()?;
    drop(pty.slave);
    let reader = pty.master.try_clone_reader().ok();
    let writer: Option<Writer> = pty.master.take_writer().ok().map(|w| Arc::new(Mutex::new(w)));
    // The screen as a terminal would show it now, fed by the reader below.
    let term = Arc::new(TermState::new(120, 40));

    let entered = match (reader, writer.clone()) {
        (Some(mut reader), Some(writer)) => {
            {
                let term = Arc::clone(&term);
                let writer = Arc::clone(&writer);
                std::thread::spawn(move || {
                    let mut buf = [0u8; 8192];
                    let mut tail = Vec::new();
                    while let Ok(n) = reader.read(&mut buf) {
                        if n == 0 {
                            break;
                        }
                        let chunk = &buf[..n];
                        // It asks where the cursor is and waits for the answer.
                        // (TermState hands back only kitty keyboard replies,
                        // left unanswered here as before: the keys sent below
                        // are plain ones.)
                        for _ in 0..cursor_queries(&mut tail, chunk) {
                            send(&writer, b"\x1b[1;1R");
                        }
                        let _ = term.advance(chunk);
                    }
                });
            }
            rename(&writer, &term, home, &session, name)
        }
        _ => false,
    };

    // Leave: Ctrl+C clears the line, a second one asks to quit; then make sure.
    if let Some(writer) = &writer {
        send(writer, b"\x03");
        std::thread::sleep(Duration::from_millis(300));
        send(writer, b"\x03");
    }
    let gone = wait_for(Duration::from_secs(2), || child.try_wait().ok().flatten().map(|_| ()));
    if gone.is_none() {
        let _ = child.kill();
        let _ = child.wait();
    }
    drop(pty.master);
    // A title that landed late still names it; an untitled transcript is
    // still a conversation the chat should carry on rather than leave behind.
    (entered && transcript(home, &session).is_some()).then_some(session)
}

/// Type `/rename <name>` once the prompt is up, Enter once it shows, and wait
/// for the title. True once Enter has gone out; false at the first step
/// before it that does not go as expected.
fn rename(writer: &Writer, term: &TermState, home: &Path, session: &str, name: &str) -> bool {
    let ready = wait_for(READY_WITHIN, || match prompt_ready(&term.read_screen()) {
        Ok(true) => Some(true),
        Ok(false) => None,
        Err(()) => Some(false),
    });
    if ready != Some(true) {
        return false;
    }
    // Let it finish drawing, then look again: a dialog may have come up since.
    std::thread::sleep(Duration::from_millis(500));
    if prompt_ready(&term.read_screen()) != Ok(true) {
        return false;
    }
    send(writer, format!("/rename {name}").as_bytes());
    if wait_for(ECHO_WITHIN, || echoed(&term.read_screen()).then_some(())).is_none() {
        return false;
    }
    std::thread::sleep(Duration::from_millis(300));
    send(writer, b"\r");
    let _ = wait_for(TITLE_WITHIN, || titled(home, session).then_some(()));
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_name_is_one_clean_line() {
        assert_eq!(clean_name("  claude/chat "), "claude/chat");
        assert_eq!(clean_name("a\nb\rc"), "a b c");
        assert_eq!(clean_name("\u{1b}[31m"), "[31m");
        assert_eq!(clean_name(&"가".repeat(300)).chars().count(), 120);
        assert_eq!(clean_name(" \n "), "");
    }

    #[test]
    fn trust_counts_for_the_folder_and_everything_under_it() {
        let config = json!({ "projects": {
            "/home/u/repo": { "hasTrustDialogAccepted": true },
            "/home/u/other": { "hasTrustDialogAccepted": false },
        }});
        assert!(trusted(&config, Path::new("/home/u/repo")));
        assert!(trusted(&config, Path::new("/home/u/repo/target/sub")));
        assert!(!trusted(&config, Path::new("/home/u/other/x")));
        assert!(!trusted(&config, Path::new("/home/u")));
        assert!(!trusted(&Value::Null, Path::new("/home/u/repo")));
    }

    #[test]
    fn the_screen_is_what_a_terminal_shows_now() {
        let term = TermState::new(120, 40);
        let _ = term.advance("\u{276f} \x1b[2mTry \"fix lint\"\x1b[22m\x1b]0;title\x07".as_bytes());
        assert_eq!(prompt_ready(&term.read_screen()), Ok(true));
        // Drawn over (as a dialog replacing the composer is): only now counts.
        let _ = term.advance("\x1b[2J\x1b[H\u{276f} 1. Yes, continue".as_bytes());
        assert_eq!(prompt_ready(&term.read_screen()), Ok(false));
    }

    #[test]
    fn type_only_at_the_empty_prompt() {
        assert_eq!(prompt_ready("\u{276f} Try \"refactor\""), Ok(true));
        assert_eq!(prompt_ready("\u{2502} \u{276f}\u{a0}Try \"refactor\" \u{2502}"), Ok(true));
        // A numbered dialog uses the same mark as its cursor.
        assert_eq!(prompt_ready("\u{276f} 1. Yes, continue"), Ok(false));
        // Even with the placeholder still on screen above it.
        assert_eq!(prompt_ready("\u{276f} Try \"x\"\n  Pick one\n\u{276f} 12. Option"), Ok(false));
        // The placeholder elsewhere is not the composer.
        assert_eq!(prompt_ready("Try \"x\"\n\u{276f}"), Ok(false));
        assert_eq!(prompt_ready("Do you trust the files in this folder? \u{276f} 1. Yes"), Err(()));
        // A folder named after trust is just a folder.
        assert_eq!(prompt_ready("~/work/trustzone\n\u{276f} Try \"x\""), Ok(true));
    }

    #[test]
    fn a_composer_without_a_placeholder_is_ready_too() {
        let rule = "\u{2500}".repeat(120);
        let composer = format!("{rule}\n\u{276f}\u{a0}\n{rule}\n  auto mode on");
        assert_eq!(prompt_ready(&composer), Ok(true));
        let term = TermState::new(120, 40);
        let _ = term.advance(composer.replace('\n', "\r\n").as_bytes());
        assert_eq!(prompt_ready(&term.read_screen()), Ok(true));
        // Something typed, a choice under the mark, or no rules around it.
        assert_eq!(prompt_ready(&format!("{rule}\n\u{276f} draft\n{rule}")), Ok(false));
        assert_eq!(prompt_ready(&format!("{rule}\n\u{276f} Resume\n  Start over\n{rule}")), Ok(false));
        assert_eq!(prompt_ready("\u{276f}\n"), Ok(false));
        // A numbered dialog above it still wins.
        assert_eq!(prompt_ready(&format!("\u{276f} 1. Yes\n{composer}")), Ok(false));
    }

    #[test]
    fn the_command_shows_in_the_composer() {
        assert!(echoed("\u{276f} /rename claude/chat"));
        assert!(!echoed("  /rename  Rename the conversation"));
        assert!(!echoed("\u{276f} Try \"x\""));
    }

    #[test]
    fn a_cursor_query_split_across_reads_is_answered_once() {
        let mut tail = Vec::new();
        assert_eq!(cursor_queries(&mut tail, b"abc\x1b[6"), 0);
        assert_eq!(cursor_queries(&mut tail, b"n def"), 1);
        assert_eq!(cursor_queries(&mut tail, b"\x1b[6n"), 1);
        assert_eq!(cursor_queries(&mut tail, b"x"), 0);
        assert_eq!(cursor_queries(&mut tail, b"\x1b[6n\x1b[6n"), 2);
    }
}
