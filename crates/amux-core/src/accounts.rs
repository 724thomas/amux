//! Several Claude accounts side by side, chosen per pane.
//!
//! Claude Code keeps its login in its config folder: `~/.claude`, or the one
//! `$CLAUDE_CONFIG_DIR` names (documented for exactly this, "Log in with
//! multiple accounts"). Two processes given two folders are therefore signed in
//! to two accounts at the same time, and a pane's account is nothing more than
//! which folder its Claude is started with.
//!
//! The person's own login is the *main* account. It has no folder here: its
//! panes run as they always did, with the variable left alone. Every account
//! added in amux gets a folder of its own (`<config>/amux/claude-accounts/<id>`)
//! that holds only what belongs to a login (credentials, `.claude.json`,
//! caches). Everything a person would miss after switching is a link into the
//! main folder: conversations, settings, skills, plugins, hooks, memory.
//!
//! What this deliberately does not do: read, copy, refresh or swap a token. The
//! person signs in with `claude auth login`, and Claude Code alone touches the
//! credentials file from then on.
//!
//! Unix only for now ([`Store::open`] is `None` elsewhere): the links need no
//! special rights there, and Windows is untested.

use std::collections::BTreeSet;
use std::fs;
use std::io::{self, Read, Seek};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// Overrides where the added accounts live, for a second amux or a test.
pub const ENV_ACCOUNTS_DIR: &str = "AMUX_ACCOUNTS_DIR";
/// What a move between accounts calls the person's own login.
pub const MAIN: &str = "main";

/// Claude Code's variable for its config folder.
pub const CONFIG_DIR: &str = "CLAUDE_CONFIG_DIR";
const USAGE_FILE: &str = "AMUX_USAGE_FILE";
const FORMAT_VERSION: u32 = 1;
/// Moved conversations remembered (the oldest go first).
const MOVED_CAP: usize = 500;

/// Folders every account shares with the main one.
///
/// `projects` (the transcripts) and `settings.json` below must stay shared
/// *together*: Claude Code deletes transcripts older than the settings'
/// `cleanupPeriodDays`, 30 days without that setting, so an account that saw
/// the conversations but not the settings would delete the person's old ones.
const SHARED_DIRS: &[&str] = &[
    "agent-memory",
    "agents",
    "commands",
    "file-history",
    "hooks",
    "output-styles",
    "paste-cache",
    "plugins",
    "projects",
    "rules",
    "session-env",
    "sessions",
    "skills",
    "tasks",
    "themes",
    "uploads",
    "workflows",
];
/// The ones Claude Code fills by itself: made in the main folder when missing,
/// or the first Claude on an account would start a separate set.
const MADE_IN_MAIN: &[&str] =
    &["file-history", "paste-cache", "plugins", "projects", "session-env", "sessions", "tasks", "uploads"];
const SHARED_FILES: &[&str] = &["CLAUDE.md", "history.jsonl", "keybindings.json", "settings.json"];

/// `.claude.json` keys an account starts out with, so a person who set Claude
/// Code up once is not walked through it again. Never the login (`oauthAccount`,
/// `userID`) and never a consent (privacy, training): those are the account's.
const UI_KEYS: &[&str] = &[
    "autoUpdates",
    "autoUpdatesProtectedForNative",
    "copyOnSelect",
    "diffSidebarOpen",
    "editorMode",
    "effortCalloutV2Dismissed",
    "fullscreenUpsellSeenCount",
    "hasCompletedClaudeInChromeOnboarding",
    "hasCompletedOnboarding",
    "hasResetAutoModeOptInForDefaultOffer",
    "hasSeenAutoDefaultNotice",
    "hasSeenAutoDefaultNudge",
    "hasSeenAutoModeOutsideReadPrompt",
    "hasSeenTasksHint",
    "installMethod",
    "lastOnboardingVersion",
    "lastReleaseNotesSeen",
    "officialMarketplaceAutoInstallAttempted",
    "officialMarketplaceAutoInstalled",
    "showExpandedTodos",
    "showSpinnerTree",
    "theme",
];
/// What the person already decided about a project folder on this machine.
const PROJECT_KEYS: &[&str] = &[
    "allowedTools",
    "disabledMcpServers",
    "disabledMcpjsonServers",
    "enabledMcpServers",
    "enabledMcpjsonServers",
    "hasClaudeMdExternalIncludesApproved",
    "hasClaudeMdExternalIncludesWarningShown",
    "hasCompletedProjectOnboarding",
    "hasTrustDialogAccepted",
    "mcpServers",
];

/// The colours an account can go by; the page knows what each looks like
/// (`ACCOUNT_COLORS` in accounts.svelte.ts). Given out in this order: the first
/// three are told apart with red-green colour blindness too, and blue comes
/// last, because in the tab bar a blue dot already means an idle tab.
pub const COLORS: &[&str] = &["aqua", "orange", "violet", "magenta", "yellow", "green", "red", "blue"];

/// Variables for a process or a shell. `None` means "not set".
pub type Env = Vec<(&'static str, Option<String>)>;

/// Who an account is signed in as, from `claude auth status`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Login {
    pub email: String,
    #[serde(default)]
    pub org: String,
    #[serde(default)]
    pub plan: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Account {
    pub id: String,
    /// The person's own word for it. With `color`, all that is shown of an
    /// account outside the accounts dialog.
    pub name: String,
    /// One of [`COLORS`]. Empty in a list saved before accounts had one; read
    /// through [`Store::load`] it never is.
    #[serde(default)]
    pub color: String,
    /// `None` until the person has signed in (or after they signed out).
    #[serde(default)]
    pub login: Option<Login>,
}

/// A conversation the person carried on with another account.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Moved {
    session: String,
    /// See [`Store::party`].
    accounts: Vec<String>,
}

/// `accounts.json`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Registry {
    version: u32,
    /// The account new workspaces start on; `None` is the main one.
    #[serde(default)]
    pub default: Option<String>,
    #[serde(default)]
    pub main_name: Option<String>,
    #[serde(default)]
    pub main_color: String,
    #[serde(default)]
    pub main_login: Option<Login>,
    #[serde(default)]
    pub accounts: Vec<Account>,
    /// `from>to` pairs the person agreed to send conversations between, each
    /// side a [`Store::party`].
    #[serde(default)]
    approved: Vec<String>,
    #[serde(default)]
    moved: Vec<Moved>,
    /// An account was removed. The conversations it started are still here.
    #[serde(default)]
    removed_any: bool,
}

impl Registry {
    pub fn get(&self, id: &str) -> Option<&Account> {
        self.accounts.iter().find(|a| a.id == id)
    }

    /// Whether the conversations here may be of several accounts. For a person
    /// who never added one, nothing about accounts is ever asked.
    pub fn several(&self) -> bool {
        self.removed_any || !self.accounts.is_empty()
    }

    /// The default account, if it still exists.
    pub fn default_account(&self) -> Option<String> {
        self.default.clone().filter(|id| self.get(id).is_some())
    }

    /// The first colour nobody has; with all of them taken, one of the least used.
    fn free_color(&self) -> String {
        let used = |color: &&&str| {
            let all = std::iter::once(&self.main_color).chain(self.accounts.iter().map(|a| &a.color));
            all.filter(|taken| taken == *color).count()
        };
        COLORS.iter().min_by_key(used).copied().unwrap_or_default().to_owned()
    }

    /// Whoever has no colour yet gets one, in the order of the list.
    fn fill_colors(&mut self) {
        let known = |color: &str| COLORS.contains(&color);
        if !known(&self.main_color) {
            self.main_color = self.free_color();
        }
        for i in 0..self.accounts.len() {
            if !known(&self.accounts[i].color) {
                self.accounts[i].color = self.free_color();
            }
        }
    }

    fn was_moved(&self, session: &str, to: &str) -> bool {
        self.moved.iter().any(|m| m.session == session && m.accounts.iter().any(|a| a == to))
    }

    fn record_move(&mut self, session: Option<&str>, from: &str, to: &str) {
        let pair = format!("{from}>{to}");
        if from != to && !self.approved.contains(&pair) {
            self.approved.push(pair);
        }
        let Some(session) = session else { return };
        let mut moved = match self.moved.iter().position(|m| m.session == session) {
            Some(i) => self.moved.remove(i),
            None => Moved { session: session.to_owned(), accounts: Vec::new() },
        };
        if !moved.accounts.iter().any(|a| a == to) {
            moved.accounts.push(to.to_owned());
        }
        self.moved.push(moved);
        let over = self.moved.len().saturating_sub(MOVED_CAP);
        self.moved.drain(..over);
    }

    fn drop_consents(&mut self, party: &str) {
        self.approved.retain(|pair| pair.split('>').all(|side| side != party));
        for moved in &mut self.moved {
            moved.accounts.retain(|a| a != party);
        }
        self.moved.retain(|m| !m.accounts.is_empty());
    }

    fn forget(&mut self, id: &str) {
        self.removed_any = true;
        self.accounts.retain(|a| a.id != id);
        if self.default.as_deref() == Some(id) {
            self.default = None;
        }
    }
}

/// The added accounts on disk, and the main folder they share.
#[derive(Debug, Clone)]
pub struct Store {
    root: PathBuf,
    main: PathBuf,
    main_config: PathBuf,
}

/// Where the added accounts live.
pub fn accounts_root() -> PathBuf {
    match std::env::var_os(ENV_ACCOUNTS_DIR).filter(|d| !d.is_empty()) {
        Some(dir) => PathBuf::from(dir),
        None => amux_protocol::config_dir().join("amux").join("claude-accounts"),
    }
}

/// The main account's `.claude.json`: inside `$CLAUDE_CONFIG_DIR` when that is
/// set, else `~/.claude.json` (next to `~/.claude`, not in it).
pub fn main_config_file() -> Option<PathBuf> {
    match std::env::var_os(CONFIG_DIR).filter(|d| !d.is_empty()) {
        Some(dir) => Some(PathBuf::from(dir).join(".claude.json")),
        None => amux_protocol::home_dir().map(|h| h.join(".claude.json")),
    }
}

/// amux started from a pane of an added account (a dev build run from an
/// agent's shell) inherits that account's folder and would take it for the main
/// one. Call before anything reads the environment and before any thread runs.
pub fn drop_inherited_account() {
    let root = accounts_root();
    if std::env::var_os(CONFIG_DIR).is_some_and(|d| Path::new(&d).starts_with(&root)) {
        std::env::remove_var(CONFIG_DIR);
        std::env::remove_var(USAGE_FILE);
    }
}

/// Get an added account ready for a Claude start and return the variables that
/// select it.
pub fn ready(id: &str) -> io::Result<Env> {
    let store = Store::open().ok_or_else(|| io::Error::other("accounts are not supported on this system"))?;
    store.prepare(id)?;
    Ok(store.env(Some(id)))
}

impl Store {
    pub fn open() -> Option<Self> {
        if !cfg!(unix) {
            return None;
        }
        Some(Self { root: accounts_root(), main: amux_protocol::claude_dir()?, main_config: main_config_file()? })
    }

    fn registry_file(&self) -> PathBuf {
        self.root.join("accounts.json")
    }

    /// The accounts as saved. An unreadable file is an error, never "none":
    /// saving over it would lose the list.
    pub fn load(&self) -> io::Result<Registry> {
        let mut registry = match fs::read(self.registry_file()) {
            Ok(raw) => serde_json::from_slice(&raw)?,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                Registry { version: FORMAT_VERSION, ..Default::default() }
            }
            Err(e) => return Err(e),
        };
        if registry.version > FORMAT_VERSION {
            return Err(io::Error::other("accounts.json was written by a newer amux"));
        }
        // Kept from the next change on (`update` writes back what it read here).
        registry.fill_colors();
        Ok(registry)
    }

    /// Change the saved accounts.
    fn update<T>(&self, change: impl FnOnce(&mut Registry) -> T) -> io::Result<T> {
        make_private_dir(&self.root)?;
        let file = self.registry_file();
        let _lock = Lock::take(&file, Duration::from_secs(2)).ok_or_else(|| io::Error::other("accounts.json is locked"))?;
        let mut registry = self.load()?;
        let out = change(&mut registry);
        write_private(&file, &serde_json::to_vec_pretty(&registry)?)?;
        Ok(out)
    }

    /// The folder of an added account. Ids reach this from a saved session too,
    /// so only one that is registered names a folder.
    fn dir(&self, id: &str) -> io::Result<PathBuf> {
        if self.load()?.get(id).is_none() {
            return Err(io::Error::new(io::ErrorKind::NotFound, "no such account"));
        }
        Ok(self.root.join(id))
    }

    /// Add an account, signed out. The person signs in with `claude auth login`
    /// in a shell that has [`Self::env`].
    pub fn add(&self, name: &str) -> io::Result<Account> {
        let id = uuid::Uuid::new_v4().simple().to_string()[..8].to_owned();
        let dir = self.root.join(&id);
        // Into the list last: a person told that adding failed must not find a
        // half-made account there, and two of them after trying again.
        let added = self.set_up(&id).and_then(|()| {
            self.update(|r| {
                r.accounts.push(Account { id, name: name.trim().to_owned(), color: r.free_color(), login: None });
                r.accounts[r.accounts.len() - 1].clone()
            })
        });
        if added.is_err() {
            let _ = fs::remove_dir_all(dir); // links and app state, nothing of the person's
        }
        added
    }

    /// `None` names the main account.
    pub fn rename(&self, id: Option<&str>, name: &str) -> io::Result<()> {
        let name = name.trim().to_owned();
        self.update(|r| match id {
            None => r.main_name = (!name.is_empty()).then_some(name),
            Some(id) => {
                if let Some(a) = r.accounts.iter_mut().find(|a| a.id == id).filter(|_| !name.is_empty()) {
                    a.name = name;
                }
            }
        })
    }

    /// `None` names the main account.
    pub fn set_color(&self, id: Option<&str>, color: &str) -> io::Result<()> {
        if !COLORS.contains(&color) {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, format!("no such colour: {color}")));
        }
        self.update(|r| match id {
            None => r.main_color = color.to_owned(),
            Some(id) => {
                if let Some(a) = r.accounts.iter_mut().find(|a| a.id == id) {
                    a.color = color.to_owned();
                }
            }
        })
    }

    pub fn set_default(&self, id: Option<&str>) -> io::Result<()> {
        self.update(|r| r.default = id.filter(|id| r.get(id).is_some()).map(str::to_owned))
    }

    pub fn set_login(&self, id: Option<&str>, login: Option<Login>) -> io::Result<()> {
        // Asked for often, changes rarely.
        let saved = self.load()?;
        if login == id.map_or(saved.main_login.clone(), |id| saved.get(id).and_then(|a| a.login.clone())) {
            return Ok(());
        }
        self.update(|r| match id {
            None => r.main_login = login,
            Some(id) => {
                if let Some(a) = r.accounts.iter_mut().find(|a| a.id == id) {
                    a.login = login;
                }
            }
        })
    }

    /// The person sent a conversation (or, without one, just a pane) from one
    /// account to another.
    pub fn record_move(&self, session: Option<&str>, from: Option<&str>, to: Option<&str>) -> io::Result<()> {
        let (from, to) = (self.party(from), self.party(to));
        self.update(|r| r.record_move(session, &from, &to))
    }

    /// Did the person send `session` to `to` themselves? Only then may a
    /// conversation another account started be carried on without asking.
    pub fn was_moved(&self, registry: &Registry, session: &str, to: Option<&str>) -> bool {
        registry.was_moved(session, &self.party(to))
    }

    /// The moves that need no more asking, as `from>to` in the list's ids.
    pub fn agreed(&self, registry: &Registry) -> Vec<String> {
        let ids = std::iter::once(None).chain(registry.accounts.iter().map(|a| Some(a.id.as_str())));
        let all: Vec<_> = ids.map(|id| (id.unwrap_or(MAIN), self.party(id))).collect();
        let pairs = all.iter().flat_map(|from| all.iter().map(move |to| (from, to)));
        pairs
            .filter(|((_, from), (_, to))| registry.approved.contains(&format!("{from}>{to}")))
            .map(|((from, _), (to, _))| format!("{from}>{to}"))
            .collect()
    }

    /// Take back what was agreed to about an account. Before it is signed out:
    /// after that nothing tells whom the consents were about.
    pub fn drop_consents(&self, id: &str) -> io::Result<()> {
        let party = self.party(Some(id));
        self.update(|r| r.drop_consents(&party))
    }

    /// One side of a consent: whoever the account is signed in as right now. A
    /// yes to sending conversations to one person's account must not hold for
    /// the next one who signs in there. (The account's id where Claude Code has
    /// not written down who it is.)
    fn party(&self, id: Option<&str>) -> String {
        match self.signed_in_as(id) {
            Some((account, organization)) => format!("{account}/{organization}"),
            None => id.unwrap_or(MAIN).to_owned(),
        }
    }

    fn signed_in_as(&self, id: Option<&str>) -> Option<Identity> {
        let config = id.map_or_else(|| self.main_config.clone(), |id| self.config_file(id));
        identity(read_object(&config)?.get("oauthAccount")?)
    }

    /// Forget an account and delete its folder. The shared data stays: it lives
    /// in the main folder, and here there are only links to it. Sign out first
    /// (`claude auth logout`), or the login only disappears from this machine.
    pub fn remove(&self, id: &str) -> io::Result<()> {
        let dir = self.dir(id)?;
        if let Ok(entries) = fs::read_dir(&dir) {
            for entry in entries {
                let entry = entry?;
                if entry.file_type()?.is_symlink() {
                    fs::remove_file(entry.path())?;
                }
            }
            // The only thing in there a person may have written with Claude.
            let plans = dir.join("plans");
            if plans.is_dir() && fs::remove_dir(&plans).is_err() {
                self.set_aside(&plans, id)?;
            }
            fs::remove_dir_all(&dir)?;
        }
        self.update(|r| r.forget(id))
    }

    /// What makes a process (or a shell) use `account`; `None` is the main one,
    /// whose variables are whatever amux itself was started with.
    pub fn env(&self, account: Option<&str>) -> Env {
        match account {
            Some(id) => {
                let dir = self.root.join(id);
                vec![
                    (CONFIG_DIR, Some(dir.to_string_lossy().into_owned())),
                    (USAGE_FILE, Some(self.usage_file(id).to_string_lossy().into_owned())),
                ]
            }
            None => [CONFIG_DIR, USAGE_FILE].map(|key| (key, std::env::var(key).ok())).to_vec(),
        }
    }

    /// The account's usage numbers, in the shape of `claude-usage.json`: the
    /// status line in its panes reads this one instead of the main account's.
    pub fn usage_file(&self, id: &str) -> PathBuf {
        self.root.join(id).join("amux-usage.json")
    }

    /// The account's `.claude.json` (the main account's: [`main_config_file`]).
    pub fn config_file(&self, id: &str) -> PathBuf {
        self.root.join(id).join(".claude.json")
    }

    /// Get an account's folder ready for a Claude start: the links in place,
    /// the app state filled in. Run before every one, because both sides move:
    /// the main folder gains a `skills/`, a project gets trusted, Claude Code
    /// replaces a link with a file of its own.
    pub fn prepare(&self, id: &str) -> io::Result<()> {
        self.dir(id)?;
        self.set_up(id)
    }

    fn set_up(&self, id: &str) -> io::Result<()> {
        let dir = self.root.join(id);
        make_private_dir(&dir)?;
        for name in SHARED_DIRS.iter().chain(SHARED_FILES) {
            if MADE_IN_MAIN.contains(name) {
                fs::create_dir_all(self.main.join(name))?;
            }
            self.share(&dir, name, id)?;
        }
        self.fill_config(id)
    }

    /// The variables of an account that could not be got ready just now (a full
    /// disk, a list that will not open), for a pane saved on it: that must not
    /// cost the pane its account. `None` where it has to, for an account that
    /// was removed, and where a `claude` typed there would see the shared
    /// conversations without the shared settings (see `SHARED_DIRS`).
    pub fn env_unprepared(&self, id: &str) -> Option<Env> {
        // With the list unreadable an id is only what a saved session says.
        let well_formed = id.len() == 8 && id.bytes().all(|b| b.is_ascii_hexdigit());
        let listed = self.load().map_or(true, |registry| registry.get(id).is_some());
        let dir = self.root.join(id);
        let settings = self.main.join("settings.json");
        let safe = !settings.exists() || fs::read_link(dir.join("settings.json")).is_ok_and(|to| to == settings);
        (well_formed && listed && dir.is_dir() && safe).then(|| self.env(Some(id)))
    }

    /// Make `<account>/<name>` a link to `<main>/<name>`. A wrong link holds
    /// nothing and is replaced. A real entry is data: it moves to the main
    /// folder when that has none, and is set aside when it does. Neither side's
    /// data is ever overwritten.
    fn share(&self, dir: &Path, name: &str, id: &str) -> io::Result<()> {
        let here = dir.join(name);
        let target = self.main.join(name);
        let in_main = fs::symlink_metadata(&target).is_ok();
        match fs::symlink_metadata(&here) {
            Ok(meta) if meta.file_type().is_symlink() => {
                if fs::read_link(&here)? == target {
                    return Ok(());
                }
                fs::remove_file(&here)?;
            }
            Ok(_) if !in_main => {
                if let Err(e) = fs::rename(&here, &target) {
                    // The main folder is on another disk, say. It stays where
                    // it is: there is nothing in the main folder it could hide.
                    tracing::warn!("claude accounts: {} is not shared: {e}", here.display());
                    return Ok(());
                }
            }
            Ok(_) if fs::remove_dir(&here).is_ok() => {} // an empty folder
            Ok(_) => self.set_aside(&here, id)?,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(e),
        }
        if fs::symlink_metadata(&target).is_err() {
            return Ok(()); // neither side has it (yet)
        }
        match symlink(&target, &here) {
            // Two starts at once: the other one made it.
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => Ok(()),
            done => done,
        }
    }

    /// Keep something out of the way, outside the account's folder so that
    /// removing the account does not take it along.
    fn set_aside(&self, path: &Path, id: &str) -> io::Result<()> {
        let keep = self.root.join("set-aside");
        make_private_dir(&keep)?;
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        let at = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis();
        let to = keep.join(format!("{id}-{at}-{name}"));
        tracing::warn!("claude accounts: {} kept as {}", path.display(), to.display());
        fs::rename(path, to)
    }

    fn fill_config(&self, id: &str) -> io::Result<()> {
        let file = self.config_file(id);
        // Not there, or not readable just now: nothing to hand on. It must not
        // pass for a main account where everything was removed.
        let Some(main) = read_object(&self.main_config) else { return Ok(()) };
        // Accounts the other folders have met. Claude Code offers "don't ask
        // again" for a move between two accounts only when it knows both.
        let mut known = Map::new();
        for other in &self.load()?.accounts {
            merge_missing(&mut known, object(read_object(&self.config_file(&other.id)).as_ref(), "knownAccounts"));
        }
        merge_missing(&mut known, object(Some(&main), "knownAccounts"));

        let exists = file.exists();
        // Claude Code takes this same lock (a folder) around its own writes. A
        // busy one is a Claude at work: the next start fills in what is missing.
        let Some(_lock) = Lock::take(&file, Duration::from_millis(250)) else { return Ok(()) };
        let before = read_object(&file);
        if exists && before.is_none() {
            return Ok(()); // not ours to repair
        }
        let before = before.unwrap_or_default();
        // What the main account said when this was done last (see `follow`).
        let last_file = self.root.join(id).join("amux-handed-on.json");
        let last = read_object(&last_file).unwrap_or_default();
        let now = handed_on(&main);
        let after = filled(&before, &main, &known, &now, &last);
        if !exists || after != before {
            write_private(&file, &serde_json::to_vec_pretty(&after)?)?;
        }
        if now != last {
            write_private(&last_file, &serde_json::to_vec_pretty(&now)?)?;
        }
        Ok(())
    }

    /// Settings a Claude on an added account needs for the project it runs in
    /// (`claude --settings <json>`): where the project's memory really is.
    ///
    /// Through the `projects` link the memory folder looks to Claude Code like
    /// a file inside somebody's `.claude`, which it asks about before every
    /// write. Named by its real path it is simply the memory folder. `None`
    /// when the person set a folder themselves (the settings are shared) or the
    /// project's folder name cannot be told.
    pub fn memory_settings(&self, cwd: &Path) -> Option<String> {
        let settings = read_object(&self.main.join("settings.json")).unwrap_or_default();
        if settings.contains_key("autoMemoryDirectory") {
            return None;
        }
        let project = project_dir_name(&project_root(&fs::canonicalize(cwd).ok()?))?;
        let main = fs::canonicalize(&self.main).ok()?;
        let memory = main.join("projects").join(project).join("memory");
        Some(serde_json::json!({ "autoMemoryDirectory": memory.to_string_lossy() }).to_string())
    }

    /// The account that started the conversation in `transcript`, when that is
    /// not `account`: its id, [`MAIN`], or "" for one that is not registered.
    /// `None` too when it cannot be told (an old transcript, no login).
    ///
    /// Claude Code asks before it sends a conversation with another account
    /// than the one that started it, but not where it takes stream-json input,
    /// as every chat's does (2.1.358): there, asking is up to amux.
    pub fn other_starter(&self, registry: &Registry, transcript: &Path, account: Option<&str>) -> Option<String> {
        let starter = started_by(transcript)?;
        if self.signed_in_as(account)? == starter {
            return None;
        }
        let mut all = std::iter::once(None).chain(registry.accounts.iter().map(|a| Some(a.id.as_str())));
        let found = all.find(|id| self.signed_in_as(*id).as_ref() == Some(&starter));
        Some(found.map_or("", |id| id.unwrap_or(MAIN)).to_owned())
    }
}

/// An account and the organization it is in, by Claude Code's own ids.
type Identity = (String, String);

/// Both ids or nothing: half an answer must not look like another account.
fn identity(of: &Value) -> Option<Identity> {
    let id = |key: &str| of[key].as_str().filter(|s| !s.is_empty()).map(str::to_owned);
    Some((id("accountUuid")?, id("organizationUuid")?))
}

/// Who started a conversation. Claude Code (2.1.341 on) puts that on its first
/// line, and again at the end each time it leaves off; it never changes within
/// one. Only the two ends are read, a transcript can be hundreds of megabytes.
fn started_by(transcript: &Path) -> Option<Identity> {
    const END: u64 = 256 * 1024;
    let mut file = fs::File::open(transcript).ok()?;
    let size = file.metadata().ok()?.len();
    [0, size.saturating_sub(END)].into_iter().find_map(|from| {
        let mut part = Vec::new();
        file.seek(io::SeekFrom::Start(from)).ok()?;
        Read::by_ref(&mut file).take(END).read_to_end(&mut part).ok()?;
        // Somebody may have talked about such a line, so its type counts.
        String::from_utf8_lossy(&part)
            .lines()
            .filter(|l| l.contains("\"session-owner\""))
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .find(|l| l["type"] == "session-owner")
            .and_then(|l| identity(&l))
    })
}

/// An account's `.claude.json` brought up to date with the main one. `now` and
/// `last` are what the main one hands on today and handed on before.
fn filled(
    config: &Map<String, Value>,
    main: &Map<String, Value>,
    known: &Map<String, Value>,
    now: &Map<String, Value>,
    last: &Map<String, Value>,
) -> Map<String, Value> {
    let mut out = config.clone();
    // One-time changes Claude Code already made to `settings.json`. The file is
    // shared, so an account that did not know would make them again.
    let done = |k: &str| {
        k == "migrationVersion" || k.ends_with("MigrationComplete") || k.ends_with("MoveDone") || k.starts_with("unpin")
    };
    for (key, value) in main {
        let own = out.get(key);
        if done(key) && own.is_none_or(|own| blank(own) || own.as_f64() < value.as_f64())
            || UI_KEYS.contains(&key.as_str()) && own.is_none()
        {
            out.insert(key.clone(), value.clone());
        }
    }
    for (uuid, account) in known {
        fill(child(&mut out, "knownAccounts"), uuid, account);
    }
    follow(&mut out, &["mcpServers"], now, last);
    let projects: BTreeSet<&String> = [now, last].iter().flat_map(|m| object(Some(m), "projects")).map(|(p, _)| p).collect();
    for path in projects {
        follow(&mut out, &["projects", path], now, last);
    }
    out
}

/// What the person goes on changing in the main account's state, and every
/// account goes along with: the MCP servers, and [`PROJECT_KEYS`].
fn handed_on(main: &Map<String, Value>) -> Map<String, Value> {
    let mut out = Map::new();
    for (name, server) in object(Some(main), "mcpServers") {
        child(&mut out, "mcpServers").insert(name.clone(), server.clone());
    }
    for (path, project) in object(Some(main), "projects") {
        for key in PROJECT_KEYS {
            if let Some(value) = project.get(key).filter(|v| !blank(v)) {
                child(child(&mut out, "projects"), path).insert((*key).to_owned(), value.clone());
            }
        }
    }
    out
}

/// Bring the values at `place` in `own` along from `last` to `now`. One that is
/// still as it was handed on follows the main account, also when that removed
/// it. One the person changed on the account itself stays, also when they
/// switched it off there. Only what was never handed on may fill a blank:
/// Claude Code writes a blank for everything nobody has decided yet.
fn follow(own: &mut Map<String, Value>, place: &[&str], now: &Map<String, Value>, last: &Map<String, Value>) {
    // Not even a place for them: the account's file was started afresh, and it
    // is given everything again. That is no choice the person made.
    let (now, last) = (at(now, place), at(own, place).and(at(last, place)));
    let keys: BTreeSet<&String> = [now, last].into_iter().flatten().flat_map(|m| m.keys()).collect();
    for key in keys {
        let (now, last) = (now.and_then(|m| m.get(key)), last.and_then(|m| m.get(key)));
        let mine = at(own, place).and_then(|m| m.get(key));
        let untouched = if last.is_some() { mine == last } else { mine.is_none_or(blank) };
        if !untouched || mine == now {
            continue;
        }
        let slot = place.iter().fold(&mut *own, |m, key| child(m, key));
        match now {
            Some(value) => slot.insert(key.clone(), value.clone()),
            None => slot.remove(key),
        };
    }
}

fn at<'a>(of: &'a Map<String, Value>, place: &[&str]) -> Option<&'a Map<String, Value>> {
    place.iter().try_fold(of, |m, key| m.get(*key)?.as_object())
}

/// A value that says nothing yet.
fn blank(value: &Value) -> bool {
    match value {
        Value::Null | Value::Bool(false) => true,
        Value::Array(a) => a.is_empty(),
        Value::Object(o) => o.is_empty(),
        _ => false,
    }
}

fn fill(into: &mut Map<String, Value>, key: &str, value: &Value) {
    if into.get(key).is_none_or(blank) {
        into.insert(key.to_owned(), value.clone());
    }
}

fn merge_missing<'a>(into: &mut Map<String, Value>, from: impl IntoIterator<Item = (&'a String, &'a Value)>) {
    for (key, value) in from {
        fill(into, key, value);
    }
}

fn object<'a>(of: Option<&'a Map<String, Value>>, key: &str) -> impl Iterator<Item = (&'a String, &'a Value)> {
    of.and_then(|m| m.get(key)).and_then(Value::as_object).into_iter().flatten()
}

fn child<'a>(of: &'a mut Map<String, Value>, key: &str) -> &'a mut Map<String, Value> {
    let slot = of.entry(key.to_owned()).or_insert_with(|| Value::Object(Map::new()));
    if !slot.is_object() {
        *slot = Value::Object(Map::new());
    }
    slot.as_object_mut().expect("made an object above")
}

fn read_object(file: &Path) -> Option<Map<String, Value>> {
    match serde_json::from_slice(&fs::read(file).ok()?).ok()? {
        Value::Object(map) => Some(map),
        _ => None,
    }
}

/// The folder Claude Code files a project's memory under: the main checkout of
/// the git repository `cwd` is in (a worktree and a subfolder share it), else
/// `cwd` itself.
fn project_root(cwd: &Path) -> PathBuf {
    for dir in cwd.ancestors() {
        let git = dir.join(".git");
        if git.is_dir() {
            return dir.to_path_buf();
        }
        // A worktree's `.git` is a file naming its folder inside the main
        // checkout's; a submodule's has no `commondir` and stands for itself.
        if let Ok(text) = fs::read_to_string(&git) {
            let main = text.strip_prefix("gitdir:").and_then(|own| {
                let own = dir.join(own.trim());
                let common = own.join(fs::read_to_string(own.join("commondir")).ok()?.trim());
                let common = fs::canonicalize(common).ok()?;
                (common.file_name()? == ".git").then(|| common.parent().map(Path::to_path_buf))?
            });
            return main.unwrap_or_else(|| dir.to_path_buf());
        }
    }
    cwd.to_path_buf()
}

/// `/home/me/proj` as Claude Code names its folder under `projects`:
/// `-home-me-proj`. `None` for a very long path, whose name it shortens in a
/// way not worth copying.
fn project_dir_name(root: &Path) -> Option<String> {
    let name: String = root
        .to_str()?
        .encode_utf16()
        .map(|u| char::from_u32(u.into()).filter(char::is_ascii_alphanumeric).unwrap_or('-'))
        .collect();
    (name.len() <= 200).then_some(name)
}

// ---- what is typed at a shell ----------------------------------------------

/// Put `text` on a shell command line as one word. The same in fish.
pub fn quoted(text: &str) -> String {
    format!("'{}'", text.replace('\'', r"'\''"))
}

/// The shell a pane opens, as `Pane::spawn` picks it.
fn shell() -> String {
    std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".into())
}

/// Whether the shell in a pane can be brought to another account.
pub fn knows_shell() -> bool {
    shell_env(&Env::new()).is_some()
}

/// The command that gives a pane's running shell the variables of an account.
/// `None` for a shell whose words for this are not known here (csh, nushell).
pub fn shell_env(env: &Env) -> Option<String> {
    shell_env_in(&shell(), env)
}

fn shell_env_in(shell: &str, env: &Env) -> Option<String> {
    let fish = match Path::new(shell).file_name()?.to_str()? {
        "fish" => true,
        "sh" | "bash" | "zsh" | "dash" | "ash" | "ksh" | "mksh" => false,
        _ => return None,
    };
    let one = |(key, value): &(&'static str, Option<String>)| match (value, fish) {
        (Some(v), false) => format!("export {key}={}", quoted(v)),
        (None, false) => format!("unset {key}"),
        (Some(v), true) => format!("set -gx {key} {}", quoted(v)),
        (None, true) => format!("set -e {key}"),
    };
    Some(env.iter().map(one).collect::<Vec<_>>().join("; "))
}

/// The same for the one command that follows it on the line, through env(1),
/// which works in every shell and wins over what its startup files have set.
pub fn command_env(env: &Env) -> String {
    let unset = env.iter().filter(|(_, value)| value.is_none()).map(|(key, _)| format!("-u {key}"));
    let set = env.iter().filter_map(|(key, value)| Some(quoted(&format!("{key}={}", value.as_ref()?))));
    std::iter::once("env".to_owned()).chain(unset).chain(set).collect::<Vec<_>>().join(" ")
}

// ---- files -----------------------------------------------------------------

/// The lock Claude Code takes around its config writes: a folder next to the
/// file, left behind only by a process that died with it.
struct Lock(PathBuf);

impl Lock {
    fn take(file: &Path, within: Duration) -> Option<Self> {
        let mut path = file.as_os_str().to_owned();
        path.push(".lock");
        let path = PathBuf::from(path);
        let deadline = Instant::now() + within;
        loop {
            match fs::create_dir(&path) {
                Ok(()) => return Some(Self(path)),
                Err(e) if e.kind() != io::ErrorKind::AlreadyExists => return None,
                Err(_) => {}
            }
            let age = fs::metadata(&path).and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok());
            if age.is_some_and(|a| a > Duration::from_secs(10)) {
                let _ = fs::remove_dir(&path);
            } else if Instant::now() >= deadline {
                return None;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

impl Drop for Lock {
    fn drop(&mut self) {
        let _ = fs::remove_dir(&self.0);
    }
}

/// Replace a file in one step, readable by the person alone.
fn write_private(file: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut tmp = file.as_os_str().to_owned();
    tmp.push(format!(".{}.tmp", std::process::id()));
    let tmp = PathBuf::from(tmp);
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    io::Write::write_all(&mut options.open(&tmp)?, bytes)?;
    fs::rename(&tmp, file)
}

fn make_private_dir(dir: &Path) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    #[cfg(unix)]
    fs::set_permissions(dir, std::os::unix::fs::PermissionsExt::from_mode(0o700))?;
    Ok(())
}

#[cfg(unix)]
fn symlink(target: &Path, here: &Path) -> io::Result<()> {
    std::os::unix::fs::symlink(target, here)
}

#[cfg(not(unix))]
fn symlink(_target: &Path, _here: &Path) -> io::Result<()> {
    Err(io::Error::other("accounts need symbolic links"))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use serde_json::json;

    /// A main folder with a login, settings and one conversation, and a store.
    fn store(tag: &str) -> (PathBuf, Store) {
        let home = std::env::temp_dir().join(format!("amux-accounts-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&home);
        let main = home.join(".claude");
        fs::create_dir_all(main.join("projects/-work")).unwrap();
        fs::write(main.join("projects/-work/one.jsonl"), "a conversation\n").unwrap();
        fs::write(main.join("settings.json"), r#"{"cleanupPeriodDays":365}"#).unwrap();
        fs::write(main.join(".credentials.json"), "main login").unwrap();
        fs::write(
            home.join(".claude.json"),
            json!({
                "theme": "dark",
                "hasCompletedOnboarding": true,
                "unpinOpus47LaunchEffort": true,
                "trainingConsentSettledAt": 5,
                "userID": "main-user",
                "oauthAccount": { "emailAddress": "main@example.com" },
                "knownAccounts": { "uuid-main": { "emailAddress": "main@example.com" } },
                "mcpServers": { "docs": { "command": "new" } },
                "projects": { "/work": { "hasTrustDialogAccepted": true, "allowedTools": [], "lastCost": 3 } },
            })
            .to_string(),
        )
        .unwrap();
        let store = Store { root: home.join("accounts"), main, main_config: home.join(".claude.json") };
        (home, store)
    }

    fn json_of(file: &Path) -> Value {
        serde_json::from_slice(&fs::read(file).unwrap()).unwrap()
    }

    #[test]
    fn an_account_shares_the_data_but_not_the_login() {
        let (home, store) = store("share");
        let id = store.add(" 회사 ").unwrap().id;
        let dir = store.root.join(&id);

        assert_eq!(store.load().unwrap().get(&id).unwrap().name, "회사");
        assert_eq!(fs::read_to_string(dir.join("projects/-work/one.jsonl")).unwrap(), "a conversation\n");
        assert_eq!(fs::read_link(dir.join("settings.json")).unwrap(), store.main.join("settings.json"));
        assert!(!dir.join(".credentials.json").exists(), "the main login must not leak into the account");
        assert!(!dir.join("skills").exists(), "nothing to link to yet");

        let config = json_of(&dir.join(".claude.json"));
        assert_eq!(config["theme"], "dark");
        assert_eq!(config["unpinOpus47LaunchEffort"], true, "the shared settings.json was already migrated");
        assert_eq!(config["projects"]["/work"], json!({ "hasTrustDialogAccepted": true }));
        for private in ["oauthAccount", "userID", "trainingConsentSettledAt"] {
            assert!(config.get(private).is_none(), "{private} belongs to the main account");
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&dir).unwrap().permissions().mode() & 0o777, 0o700);
            let file = fs::metadata(dir.join(".claude.json")).unwrap();
            assert_eq!(file.permissions().mode() & 0o777, 0o600);
        }
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn preparing_again_repairs_links_and_loses_nothing() {
        let (home, store) = store("repair");
        let id = store.add("b").unwrap().id;
        let dir = store.root.join(&id);

        // Claude Code on the account made a folder the main one lacks.
        fs::create_dir_all(dir.join("skills/mine")).unwrap();
        // It replaced a link by a file of its own, while main has one too.
        fs::remove_file(dir.join("settings.json")).unwrap();
        fs::write(dir.join("settings.json"), "account's").unwrap();
        // And an empty folder stands where a link should be.
        fs::remove_file(dir.join("sessions")).unwrap();
        fs::create_dir(dir.join("sessions")).unwrap();
        // A link that points somewhere else.
        fs::remove_file(dir.join("tasks")).unwrap();
        symlink(Path::new("/nonexistent"), &dir.join("tasks")).unwrap();

        store.prepare(&id).unwrap();

        assert!(store.main.join("skills/mine").is_dir(), "adopted by the main folder");
        for name in ["skills", "settings.json", "sessions", "tasks"] {
            assert_eq!(fs::read_link(dir.join(name)).unwrap(), store.main.join(name));
        }
        assert_eq!(fs::read_to_string(store.main.join("settings.json")).unwrap(), r#"{"cleanupPeriodDays":365}"#);
        let aside: Vec<_> = fs::read_dir(store.root.join("set-aside")).unwrap().flatten().collect();
        assert_eq!(aside.len(), 1);
        assert_eq!(fs::read_to_string(aside[0].path()).unwrap(), "account's");
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn removing_an_account_leaves_the_shared_data_alone() {
        let (home, store) = store("remove");
        let gone = store.add("gone").unwrap().id;
        let stays = store.add("stays").unwrap().id;
        let dir = store.root.join(&gone);
        fs::create_dir_all(dir.join("plans")).unwrap();
        fs::write(dir.join("plans/idea.md"), "a plan").unwrap();
        fs::write(dir.join(".credentials.json"), "account login").unwrap();
        store.set_default(Some(&gone)).unwrap();
        store.record_move(Some("s-1"), None, Some(&gone)).unwrap();
        store.record_move(Some("s-1"), Some(&gone), Some(&stays)).unwrap();

        store.drop_consents(&gone).unwrap();
        store.remove(&gone).unwrap();

        assert!(!dir.exists());
        assert_eq!(fs::read_to_string(store.main.join("projects/-work/one.jsonl")).unwrap(), "a conversation\n");
        assert_eq!(fs::read_to_string(store.main.join(".credentials.json")).unwrap(), "main login");
        let aside: Vec<_> = fs::read_dir(store.root.join("set-aside")).unwrap().flatten().collect();
        assert_eq!(fs::read_to_string(aside[0].path().join("idea.md")).unwrap(), "a plan");

        let registry = store.load().unwrap();
        assert_eq!(registry.default, None);
        assert_eq!(registry.approved, Vec::<String>::new(), "both pairs named the removed account");
        assert!(registry.was_moved("s-1", &stays));
        assert!(!registry.was_moved("s-1", &gone));
        assert!(store.prepare(&gone).is_err(), "a pane saved on it must fall back, not bring the folder back");
        assert!(store.prepare("../..").is_err());
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn an_accounts_own_state_survives_the_fill() {
        let own = json!({
            "theme": "light",
            "copyOnSelect": false,
            "migrationVersion": 13,
            "userID": "b",
            "knownAccounts": { "uuid-b": { "emailAddress": "b@example.com" } },
            "mcpServers": { "docs": { "command": "own" }, "only-b": { "command": "x" } },
            "projects": { "/work": { "hasTrustDialogAccepted": false, "allowedTools": ["Bash"], "lastCost": 1 } },
        });
        let main = json!({
            "theme": "dark",
            "copyOnSelect": true,
            "migrationVersion": 14,
            "mcpServers": { "docs": { "command": "new" }, "web": { "command": "w" } },
            "projects": {
                "/work": { "hasTrustDialogAccepted": true, "allowedTools": ["Read"], "lastCost": 9 },
                "/never-trusted": { "hasTrustDialogAccepted": false, "lastCost": 2 },
            },
        });
        let known = json!({ "uuid-main": { "emailAddress": "main@example.com" } });
        let map = |v: &Value| v.as_object().unwrap().clone();
        let now = handed_on(&map(&main));
        let out = Value::Object(filled(&map(&own), &map(&main), &map(&known), &now, &Map::new()));
        assert_eq!(
            out,
            json!({
                "theme": "light",
                "copyOnSelect": false,
                "migrationVersion": 14,
                "userID": "b",
                "knownAccounts": {
                    "uuid-b": { "emailAddress": "b@example.com" },
                    "uuid-main": { "emailAddress": "main@example.com" },
                },
                "mcpServers": { "docs": { "command": "own" }, "only-b": { "command": "x" }, "web": { "command": "w" } },
                "projects": { "/work": { "hasTrustDialogAccepted": true, "allowedTools": ["Bash"], "lastCost": 1 } },
            })
        );
        let again = filled(&map(&out), &map(&main), &map(&known), &now, &now);
        assert_eq!(Value::Object(again), out, "nothing left to write the second time");
    }

    #[test]
    fn what_was_handed_on_goes_along_until_the_person_changes_it() {
        let (home, store) = store("follow");
        let servers = |names: &[&str]| names.iter().map(|n| ((*n).to_owned(), json!({ "command": n }))).collect::<Map<_, _>>();
        let main_says = |mcp: &[&str], off: &[&str]| {
            let main = json!({
                "mcpServers": servers(mcp),
                "projects": { "/work": { "disabledMcpServers": off, "hasTrustDialogAccepted": true } },
            });
            fs::write(&store.main_config, main.to_string()).unwrap();
        };
        main_says(&["docs", "web", "mail"], &["web"]);
        let id = store.add("b").unwrap().id;
        let file = store.config_file(&id);
        let names = |v: &Value| v.as_object().unwrap().keys().cloned().collect::<Vec<_>>();
        assert_eq!(names(&json_of(&file)["mcpServers"]), ["docs", "mail", "web"]);

        // On the account: a server of its own, one changed, and in the project
        // the one that was off is on again.
        let mut own = json_of(&file);
        own["mcpServers"]["mine"] = json!({ "command": "mine" });
        own["mcpServers"]["mail"] = json!({ "command": "changed" });
        own["projects"]["/work"]["disabledMcpServers"] = json!([]);
        fs::write(&file, own.to_string()).unwrap();
        store.prepare(&id).unwrap();
        assert_eq!(json_of(&file), own, "nothing comes back by itself");

        // The person removes the servers from their own login, and trusts no more.
        fs::write(&store.main_config, json!({ "mcpServers": servers(&["web"]) }).to_string()).unwrap();
        store.prepare(&id).unwrap();
        let after = json_of(&file);
        assert_eq!(names(&after["mcpServers"]), ["mail", "mine", "web"], "docs went, what is the account's own stays");
        assert_eq!(after["projects"]["/work"], json!({ "disabledMcpServers": [] }));

        // Unreadable for a moment, or gone: that removes nothing.
        for broken in [Some("{ half"), None] {
            match broken {
                Some(text) => fs::write(&store.main_config, text).unwrap(),
                None => fs::remove_file(&store.main_config).unwrap(),
            }
            store.prepare(&id).unwrap();
            assert_eq!(json_of(&file), after);
        }

        // The account's own file is gone, or Claude Code has begun a new one:
        // everything is handed on again.
        main_says(&["docs"], &["docs"]);
        store.prepare(&id).unwrap();
        for fresh in [None, Some(json!({ "projects": { "/else": { "hasTrustDialogAccepted": true } } }))] {
            match &fresh {
                Some(state) => fs::write(&file, state.to_string()).unwrap(),
                None => fs::remove_file(&file).unwrap(),
            }
            store.prepare(&id).unwrap();
            let config = json_of(&file);
            assert_eq!(names(&config["mcpServers"]), ["docs"], "{fresh:?}");
            assert_eq!(config["projects"]["/work"]["hasTrustDialogAccepted"], true, "{fresh:?}");
            assert_eq!(config["projects"]["/work"]["disabledMcpServers"], json!(["docs"]), "{fresh:?}");
        }
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn a_claude_writing_its_config_is_not_written_over() {
        let (home, store) = store("lock");
        let id = store.add("b").unwrap().id;
        let file = store.root.join(&id).join(".claude.json");
        fs::write(&file, "{}").unwrap();
        fs::create_dir(store.root.join(&id).join(".claude.json.lock")).unwrap();
        store.prepare(&id).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "{}", "wrote while Claude Code held the lock");
        fs::remove_dir(store.root.join(&id).join(".claude.json.lock")).unwrap();
        store.prepare(&id).unwrap();
        assert_eq!(json_of(&file)["theme"], "dark");
        assert!(!store.root.join(&id).join(".claude.json.lock").exists(), "gave the lock back");

        fs::write(&file, "{ half a fi").unwrap();
        store.prepare(&id).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "{ half a fi", "Claude Code repairs its own file");
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn an_unreadable_list_is_an_error_not_an_empty_one() {
        let (home, store) = store("broken");
        store.add("b").unwrap();
        fs::write(store.registry_file(), "{ not json").unwrap();
        assert!(store.load().is_err());
        assert!(store.add("c").is_err());
        assert_eq!(fs::read_to_string(store.registry_file()).unwrap(), "{ not json");
        fs::write(store.registry_file(), r#"{"version":99}"#).unwrap();
        assert!(store.load().is_err());
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn every_account_has_a_colour_and_keeps_it() {
        let (home, store) = store("colours");
        let colors = || {
            let r = store.load().unwrap();
            std::iter::once(r.main_color).chain(r.accounts.into_iter().map(|a| a.color)).collect::<Vec<_>>()
        };
        assert_eq!(colors(), ["aqua"], "the main account, before anything was added");

        // A list from before accounts had colours.
        make_private_dir(&store.root).unwrap();
        fs::write(
            store.registry_file(),
            r#"{"version":1,"accounts":[{"id":"aaaaaaaa","name":"a@b.c"},{"id":"bbbbbbbb","name":"b"}]}"#,
        )
        .unwrap();
        assert_eq!(colors(), ["aqua", "orange", "violet"]);

        // Any change at all keeps them: the one that is left does not turn orange.
        store.remove("aaaaaaaa").unwrap();
        assert_eq!(colors(), ["aqua", "violet"]);
        assert_eq!(store.add("c").unwrap().color, "orange", "the first nobody has");

        store.set_color(None, "red").unwrap();
        store.set_color(Some("bbbbbbbb"), "blue").unwrap();
        assert!(store.set_color(None, "#fff").is_err());
        assert_eq!(colors(), ["red", "blue", "orange"]);

        for _ in 3..COLORS.len() {
            store.add("more").unwrap();
        }
        let mut all = colors();
        all.sort();
        all.dedup();
        assert_eq!(all.len(), COLORS.len(), "each colour once, as long as there are enough");
        assert_eq!(store.add("ninth").unwrap().color, "aqua", "then from the start again");
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn moves_are_remembered_per_conversation_and_bounded() {
        let mut r = Registry::default();
        r.record_move(Some("first"), "a", "b");
        assert_eq!(r.approved, ["a>b"]);
        assert!(r.was_moved("first", "b"));
        assert!(!r.was_moved("first", "a"), "it was sent to b, not to a");
        assert!(!r.was_moved("other", "b"), "agreeing to a pair says nothing about other conversations");
        r.record_move(Some("first"), "b", "a");
        assert!(r.was_moved("first", "a"));
        // Claude Code asked about a conversation found here some other way.
        r.record_move(Some("found"), "b", "b");
        assert!(r.was_moved("found", "b"));
        for i in 0..MOVED_CAP {
            r.record_move(Some(&format!("s{i}")), "a", "b");
        }
        assert_eq!(r.moved.len(), MOVED_CAP);
        assert!(!r.was_moved("first", "b"), "the oldest went");
        assert_eq!(r.approved, ["a>b", "b>a"]);
    }

    #[test]
    fn a_consent_is_about_who_is_signed_in() {
        let (home, store) = store("consent");
        let id = store.add("b").unwrap().id;
        let sign_in = |who: Option<&str>| {
            let login = who.map(|who| json!({ "accountUuid": who, "organizationUuid": "org" }));
            fs::write(store.config_file(&id), json!({ "oauthAccount": login }).to_string()).unwrap();
        };
        let agreed = || {
            let registry = store.load().unwrap();
            (store.agreed(&registry), store.was_moved(&registry, "s", Some(&id)))
        };
        let pair = format!("main>{id}");
        sign_in(Some("B"));
        store.record_move(Some("s"), None, Some(&id)).unwrap();
        assert_eq!(agreed(), (vec![pair.clone()], true));

        sign_in(Some("C"));
        assert_eq!(agreed(), (vec![], false), "nobody agreed to send anything to C");
        sign_in(None);
        assert_eq!(agreed(), (vec![], false));
        sign_in(Some("B"));
        assert_eq!(agreed(), (vec![pair], true), "signing out and in again takes nothing back");

        // Removing the account does.
        store.drop_consents(&id).unwrap();
        assert_eq!(agreed(), (vec![], false));
        assert!(store.load().unwrap().moved.is_empty());
        let _ = fs::remove_dir_all(home);
    }

    /// The lines as Claude Code 2.1.358 writes them.
    #[test]
    fn a_conversation_of_another_account_is_told_apart() {
        let (home, store) = store("starter");
        let id = store.add("b").unwrap().id;
        let login = |uuid: &str, org: &str| json!({ "oauthAccount": { "accountUuid": uuid, "organizationUuid": org } });
        fs::write(&store.main_config, login("A", "org-a").to_string()).unwrap();
        fs::write(store.config_file(&id), login("B", "org-b").to_string()).unwrap();
        let registry = store.load().unwrap();
        let file = home.join("t.jsonl");
        let starter = |lines: &str, account: Option<&str>| {
            fs::write(&file, lines).unwrap();
            store.other_starter(&registry, &file, account)
        };
        let owner = |uuid: &str, org: &str| {
            format!("{{\"type\":\"session-owner\",\"sessionId\":\"s\",\"accountUuid\":\"{uuid}\",\"organizationUuid\":\"{org}\",\"via\":\"login\"}}\n")
        };

        assert_eq!(starter(&owner("A", "org-a"), None), None);
        assert_eq!(starter(&owner("A", "org-a"), Some(&id)).as_deref(), Some(MAIN));
        assert_eq!(starter(&owner("B", "org-b"), None), Some(id.clone()));
        assert_eq!(starter(&owner("C", "org-c"), None).as_deref(), Some(""), "an account amux does not have");
        assert_eq!(starter(&owner("A", "org-z"), None).as_deref(), Some(""), "limits are the organization's");

        // Nothing to go by: no line, half a line, only talk of one.
        let talk = r#"{"type":"user","message":"{\"type\":\"session-owner\",\"accountUuid\":\"C\"}"}"#;
        for lines in ["", "{}\n", talk, "{\"type\":\"session-owner\",\"accountUuid\":\"C\"}\n"] {
            assert_eq!(starter(lines, None), None, "{lines}");
        }
        // An older conversation, carried on lately: the line is near the end.
        let long = format!("{}{}{{\"type\":\"last\"}}\n", "{\"type\":\"user\"}\n".repeat(60_000), owner("C", "org-c"));
        assert_eq!(starter(&long, None).as_deref(), Some(""));
        // The account the pane is on is signed out: Claude Code says so itself.
        fs::write(&store.main_config, "{}").unwrap();
        assert_eq!(starter(&owner("B", "org-b"), None), None);

        assert!(registry.several());
        store.remove(&id).unwrap();
        assert!(store.load().unwrap().several(), "its conversations are still here");
        assert!(!Registry::default().several());
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn a_projects_memory_is_named_as_claude_code_names_it() {
        let (home, store) = store("memory");
        let home = fs::canonicalize(home).unwrap();
        let repo = home.join("내 repo.v2");
        fs::create_dir_all(repo.join(".git/worktrees/side")).unwrap();
        fs::create_dir_all(repo.join("src")).unwrap();
        fs::write(repo.join(".git/worktrees/side/commondir"), "../..\n").unwrap();
        let side = home.join("side");
        fs::create_dir_all(side.join("src")).unwrap();
        fs::write(side.join(".git"), format!("gitdir: {}\n", repo.join(".git/worktrees/side").display())).unwrap();
        let module = repo.join("module");
        fs::create_dir_all(repo.join(".git/modules/module")).unwrap();
        fs::create_dir_all(&module).unwrap();
        fs::write(module.join(".git"), "gitdir: ../.git/modules/module\n").unwrap();

        assert_eq!(project_root(&repo.join("src")), repo);
        assert_eq!(project_root(&side.join("src")), repo, "a worktree shares the main checkout's memory");
        assert_eq!(project_root(&module), module);

        assert_eq!(project_dir_name(Path::new("/a/내 repo.v2")).unwrap(), "-a---repo-v2");
        assert_eq!(project_dir_name(Path::new("/😀")).unwrap(), "---", "counted in UTF-16 units");
        assert_eq!(project_dir_name(Path::new(&"/x".repeat(150))), None);

        let settings: Value = serde_json::from_str(&store.memory_settings(&side).unwrap()).unwrap();
        let name = project_dir_name(&repo).unwrap();
        let expected = home.join(".claude/projects").join(name).join("memory");
        assert_eq!(settings, json!({ "autoMemoryDirectory": expected.to_str().unwrap() }));

        fs::write(store.main.join("settings.json"), r#"{"autoMemoryDirectory":"/mine"}"#).unwrap();
        assert_eq!(store.memory_settings(&side), None, "the person chose a folder");
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn shells_get_the_variables_in_their_own_words() {
        let env: Env = vec![("CLAUDE_CONFIG_DIR", Some("/it's here".into())), ("AMUX_USAGE_FILE", None)];
        let posix = r"export CLAUDE_CONFIG_DIR='/it'\''s here'; unset AMUX_USAGE_FILE";
        assert_eq!(shell_env_in("/bin/zsh", &env).unwrap(), posix);
        let fish = r"set -gx CLAUDE_CONFIG_DIR '/it'\''s here'; set -e AMUX_USAGE_FILE";
        assert_eq!(shell_env_in("/usr/bin/fish", &env).unwrap(), fish);
        for other in ["/bin/tcsh", "/usr/bin/nu", ""] {
            assert_eq!(shell_env_in(other, &env), None, "{other}: nothing rather than the wrong words");
        }
        let one_command = command_env(&env);
        assert_eq!(one_command, r"env -u AMUX_USAGE_FILE 'CLAUDE_CONFIG_DIR=/it'\''s here'");
        // The shell reads back exactly what was meant.
        let show = r#"printf '%s|%s' "$CLAUDE_CONFIG_DIR" "$AMUX_USAGE_FILE""#;
        for line in [format!("{posix}; {show}"), format!("{one_command} sh -c {}", quoted(show))] {
            let line = format!("export AMUX_USAGE_FILE=x; {line}");
            let out = std::process::Command::new("sh").arg("-c").arg(line).output().unwrap();
            assert_eq!(String::from_utf8_lossy(&out.stdout), "/it's here|");
        }
    }

    #[test]
    fn adding_leaves_nothing_behind_when_it_fails() {
        let (home, store) = store("half-added");
        // A file where the shared folder should be: no link can be made.
        fs::remove_dir_all(store.main.join("projects")).unwrap();
        fs::write(store.main.join("projects"), "").unwrap();
        assert!(store.add("b").is_err());
        assert_eq!(fs::read_dir(&store.root).unwrap().count(), 0, "no folder, no list");
        let registry = store.load().unwrap();
        assert!(!registry.several(), "nothing about accounts is asked of somebody who has just one");
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn what_cannot_go_to_the_main_folder_stays_usable() {
        use std::os::unix::fs::PermissionsExt;
        let (home, store) = store("elsewhere");
        let id = store.add("b").unwrap().id;
        let dir = store.root.join(&id);
        fs::create_dir_all(dir.join("skills/mine")).unwrap();
        // Read-only stands in for another disk: a rename fails there too.
        fs::set_permissions(&store.main, PermissionsExt::from_mode(0o500)).unwrap();
        let prepared = store.prepare(&id);
        fs::set_permissions(&store.main, PermissionsExt::from_mode(0o700)).unwrap();
        prepared.unwrap();
        assert!(dir.join("skills/mine").is_dir());
        assert_eq!(fs::read_link(dir.join("settings.json")).unwrap(), store.main.join("settings.json"));
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn a_pane_keeps_an_account_that_is_only_not_ready() {
        let (home, store) = store("unprepared");
        let id = store.add("b").unwrap().id;
        let dir = store.root.join(&id);
        let list = fs::read(store.registry_file()).unwrap();

        fs::write(store.registry_file(), "{ not json").unwrap();
        assert!(store.prepare(&id).is_err());
        assert_eq!(store.env_unprepared(&id), Some(store.env(Some(&id))));
        for made_up in ["../x", "", "0123abcd"] {
            assert_eq!(store.env_unprepared(made_up), None, "{made_up}");
        }
        // Conversations without the settings that keep them: not even then.
        fs::remove_file(dir.join("settings.json")).unwrap();
        assert_eq!(store.env_unprepared(&id), None);

        fs::write(store.registry_file(), list).unwrap();
        store.prepare(&id).unwrap();
        assert!(store.env_unprepared(&id).is_some());
        fs::write(store.registry_file(), r#"{"version":1}"#).unwrap();
        assert_eq!(store.env_unprepared(&id), None, "it was removed");
        let _ = fs::remove_dir_all(home);
    }
}
