//! Shared types between the amux engine, the Tauri app, and the `amux` CLI.
//!
//! Everything that crosses a process or IPC boundary lives here:
//! entity IDs, the state `Snapshot` mirrored to the frontend, and the
//! JSON-RPC 2.0 envelope spoken over the Unix socket.

use serde::{Deserialize, Serialize};
use std::fmt;

// ---------------------------------------------------------------------------
// IDs
// ---------------------------------------------------------------------------

macro_rules! id_type {
    ($name:ident, $prefix:literal) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
        #[serde(transparent)]
        pub struct $name(pub uuid::Uuid);

        impl $name {
            pub fn new() -> Self {
                Self(uuid::Uuid::new_v4())
            }

            /// Short human-friendly form used by the CLI (`p-3fa2c1`).
            pub fn short(&self) -> String {
                format!("{}-{}", $prefix, &self.0.simple().to_string()[..6])
            }
        }

        impl Default for $name {
            fn default() -> Self {
                Self::new()
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                write!(f, "{}", self.0)
            }
        }
    };
}

id_type!(PaneId, "p");
id_type!(WorkspaceId, "w");
id_type!(TabId, "t");

// ---------------------------------------------------------------------------
// Snapshot (engine state mirrored to the frontend / returned by the socket)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SplitAxis {
    Horizontal,
    Vertical,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum LayoutNode {
    Leaf {
        pane: PaneId,
    },
    Split {
        axis: SplitAxis,
        ratio: f32,
        first: Box<LayoutNode>,
        second: Box<LayoutNode>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NotifyKind {
    Attention,
    Done,
    Progress,
    Bell,
    Idle,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PaneNotification {
    pub kind: NotifyKind,
    pub title: Option<String>,
    pub body: Option<String>,
}

/// Pane work status, shown as a colored chip in the sidebar.
/// Every pane is always in exactly one of these five states.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PaneStatus {
    /// Work is in progress right now (red).
    Processing,
    /// Work finished and the user has not looked yet (green).
    Processed,
    /// Nothing in flight; the user has seen the latest result (blue).
    #[default]
    Idle,
    /// The app is waiting for user input — hook/bell signal (yellow).
    Waiting,
    /// The user marked this pane done and under review (magenta). Unlike the
    /// other four, this one is *pinned*: it is set only by an explicit
    /// `pane.set_done` and no automatic writer (hooks, bell, silence
    /// heuristic, focus) may overwrite it. Being in this state IS the pin —
    /// there is no separate flag to keep in sync. Clearing it hands the pane
    /// back to the automatic states.
    Done,
}

impl PaneStatus {
    /// Pinned states are owned by the user; every automatic status writer
    /// must bail on them. See `Engine::set_pane_status`.
    pub fn is_pinned(self) -> bool {
        matches!(self, PaneStatus::Done)
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PaneMeta {
    pub cwd: Option<String>,
    pub git_branch: Option<String>,
    pub listening_ports: Vec<u16>,
    pub title: Option<String>,
    /// kitty keyboard protocol (disambiguate) active — the frontend switches
    /// key encodings (Esc, modified Enter) and shift+arrow passthrough on it.
    pub kitty_keyboard: bool,
}

/// A pane carries no name of its own: the *tab* is the named unit the user
/// sees and renames, and every pane inside it borrows that name (with an
/// ordinal suffix when the tab is split into more than one pane).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PaneInfo {
    pub id: PaneId,
    pub workspace: WorkspaceId,
    /// Which tab's split tree this pane is a leaf of. Broadcast, visibility
    /// and labelling are all scoped by this.
    pub tab: TabId,
    pub meta: PaneMeta,
    pub notification: Option<PaneNotification>,
    pub status: PaneStatus,
    pub exited: bool,
    /// Id of the Claude Code conversation running here, as reported by the
    /// hooks. `None` when no Claude session has announced itself — which is
    /// also the case for every session that started before the hooks began
    /// reporting it.
    #[serde(default)]
    pub claude_session: Option<String>,
    /// Id of the added Claude account this pane runs Claude on; `None` is the
    /// person's own login.
    #[serde(default)]
    pub claude_account: Option<String>,
    /// The pane shows a structured Claude chat instead of its terminal. The
    /// shell underneath keeps running untouched; this only says which view is
    /// on screen and that a chat process owns the pane's agent status.
    #[serde(default)]
    pub chat: bool,
    /// Epoch ms of the oldest mid-turn permission/input request Claude is
    /// still blocked on. Survives the user merely looking at the pane (which
    /// turns the `waiting` chip idle), so supervisors can tell "seen" from
    /// "answered". `None` when nothing is pending.
    #[serde(default)]
    pub unanswered_since_ms: Option<u64>,
    /// Claude ended while a turn was in flight without saying goodbye (crash,
    /// kill, or an exit whose SessionEnd hook never arrived).
    #[serde(default)]
    pub ended_mid_turn: bool,
}

/// One tab: a named screen holding its own split tree. Exactly one tab per
/// workspace is on screen at a time; the rest stay alive and hidden.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TabInfo {
    pub id: TabId,
    pub name: String,
    pub layout: LayoutNode,
    pub active_pane: Option<PaneId>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkspaceInfo {
    pub id: WorkspaceId,
    pub name: String,
    /// Tab-bar order.
    pub tabs: Vec<TabInfo>,
    pub active_tab: Option<TabId>,
}

/// One entry in the notification history (sidebar bottom panel).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NotificationEntry {
    pub pane: PaneId,
    /// Name of the tab the pane belongs to (panes have no name of their own).
    pub tab_name: String,
    pub kind: NotifyKind,
    pub title: Option<String>,
    pub body: Option<String>,
    /// Unix epoch milliseconds.
    pub at_ms: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Snapshot {
    pub workspaces: Vec<WorkspaceInfo>,
    pub panes: Vec<PaneInfo>,
    pub active_workspace: Option<WorkspaceId>,
    /// Most recent first, bounded.
    pub notifications: Vec<NotificationEntry>,
}

// ---------------------------------------------------------------------------
// JSON-RPC 2.0 envelope (NDJSON over the Unix socket)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RpcRequest {
    pub jsonrpc: String,
    pub id: serde_json::Value,
    pub method: String,
    #[serde(default)]
    pub params: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RpcError {
    pub code: i64,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RpcResponse {
    pub jsonrpc: String,
    pub id: serde_json::Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<RpcError>,
}

impl RpcResponse {
    pub fn ok(id: serde_json::Value, result: serde_json::Value) -> Self {
        Self { jsonrpc: "2.0".into(), id, result: Some(result), error: None }
    }

    pub fn err(id: serde_json::Value, code: i64, message: impl Into<String>) -> Self {
        Self {
            jsonrpc: "2.0".into(),
            id,
            result: None,
            error: Some(RpcError { code, message: message.into() }),
        }
    }
}

/// JSON-RPC error codes (standard range plus an application range).
pub mod rpc_codes {
    pub const PARSE_ERROR: i64 = -32700;
    pub const INVALID_REQUEST: i64 = -32600;
    pub const METHOD_NOT_FOUND: i64 = -32601;
    pub const INVALID_PARAMS: i64 = -32602;
    pub const INTERNAL_ERROR: i64 = -32603;
    /// Referenced pane/workspace does not exist.
    pub const NOT_FOUND: i64 = -32000;
    /// Pane exists but its process has exited.
    pub const PANE_EXITED: i64 = -32001;
}

/// Per-user configuration directory, the one every amux tool has to agree on:
/// the app writes `amux/session.json` here, the phone sidecar keeps its
/// certificate authority in `amux/ca/`, and `scripts/capture-session.py` reads
/// the session back. Two tools disagreeing means a session that never restores
/// or a phone that has to be paired again.
///
/// `XDG_CONFIG_HOME` wins everywhere — it is set on purpose, by someone who
/// means it. After that the platforms part ways, and Windows deliberately does
/// *not* consult `$HOME`: Windows has no `$HOME` of its own, but Git Bash and
/// MSYS invent one for the shells they launch. Honouring it would put the
/// config under `C:\Users\<you>\.config` for anything started from such a
/// shell and under `%APPDATA%` for the app started from its shortcut — one
/// machine, two config directories, decided by which terminal you happened to
/// open.
pub fn config_dir() -> std::path::PathBuf {
    use std::path::PathBuf;

    if let Some(explicit) = std::env::var_os("XDG_CONFIG_HOME") {
        return PathBuf::from(explicit);
    }
    #[cfg(windows)]
    {
        std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("."))
    }
    #[cfg(not(windows))]
    {
        std::env::var_os("HOME")
            .map(|h| PathBuf::from(h).join(".config"))
            .unwrap_or_else(|| PathBuf::from("."))
    }
}

/// The user's home folder, as Claude Code itself resolves it (Node's
/// `os.homedir()`): `$HOME` on Unix, `%USERPROFILE%` on Windows.
///
/// Windows ignores `$HOME` for the same reason as [`config_dir`]: Git Bash and
/// MSYS invent one for the shells they launch, while the app started from its
/// shortcut has none at all. Reading `$HOME` there made every lookup under
/// `~/.claude` fail with "no home directory" for the installed app.
pub fn home_dir() -> Option<std::path::PathBuf> {
    #[cfg(windows)]
    let home = std::env::var_os("USERPROFILE");
    #[cfg(not(windows))]
    let home = std::env::var_os("HOME");
    home.filter(|h| !h.is_empty()).map(std::path::PathBuf::from)
}

/// Claude Code's state directory: `$CLAUDE_CONFIG_DIR` when set, else
/// `~/.claude` (see [`home_dir`]). Transcripts (`projects/`), the live
/// session registry (`sessions/`) and the credentials file all live here.
pub fn claude_dir() -> Option<std::path::PathBuf> {
    if let Some(dir) = std::env::var_os("CLAUDE_CONFIG_DIR").filter(|d| !d.is_empty()) {
        return Some(std::path::PathBuf::from(dir));
    }
    home_dir().map(|h| h.join(".claude"))
}

/// Canonical local-socket name both the app (server) and the `amux` CLI
/// (client) feed to the `interprocess` crate, which maps it to the right
/// OS primitive:
/// - **Unix**: a filesystem path — `$XDG_RUNTIME_DIR/amux/amux.sock`, falling
///   back to `/tmp/amux-$UID/amux.sock` — opened as a Unix domain socket.
/// - **Windows**: a short name — `amux-<user>.sock` — mapped to the named pipe
///   `\\.\pipe\amux-<user>.sock` (there is no filesystem path on Windows).
///
/// `$AMUX_SOCKET` (injected into every pane) overrides the default, so the
/// in-pane CLI always reaches the app instance that spawned it.
pub fn default_socket_name() -> String {
    if let Some(explicit) = std::env::var_os(env_keys::SOCKET) {
        return explicit.to_string_lossy().into_owned();
    }

    #[cfg(windows)]
    {
        // Named pipes are machine-global, so scope the name to the user to
        // avoid colliding with another account's amux on the same box.
        let user = std::env::var("USERNAME").unwrap_or_else(|_| "user".into());
        let user: String = user
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
            .collect();
        format!("amux-{user}.sock")
    }

    #[cfg(not(windows))]
    {
        let dir = std::env::var_os("XDG_RUNTIME_DIR")
            .map(|d| std::path::PathBuf::from(d).join("amux"))
            .unwrap_or_else(|| {
                let uid = unsafe { libc_geteuid() };
                std::path::PathBuf::from(format!("/tmp/amux-{uid}"))
            });
        dir.join("amux.sock").to_string_lossy().into_owned()
    }
}

// Avoid a libc dependency for one call: geteuid via extern. Unix-only — there
// is no such symbol on Windows (which uses a named pipe, not a /tmp path).
#[cfg(not(windows))]
extern "C" {
    #[link_name = "geteuid"]
    fn libc_geteuid() -> u32;
}

/// Environment variables injected into every pane's child process.
pub mod env_keys {
    pub const PANE_ID: &str = "AMUX_PANE_ID";
    pub const WORKSPACE_ID: &str = "AMUX_WORKSPACE_ID";
    pub const SOCKET: &str = "AMUX_SOCKET";
}

// ---------------------------------------------------------------------------
// RPC method params/results (shared between the server and the CLI)
// ---------------------------------------------------------------------------

pub mod methods {
    use serde::{Deserialize, Serialize};

    use crate::SplitAxis;

    #[derive(Debug, Serialize, Deserialize)]
    #[derive(Default)]
    pub struct WorkspaceCreateParams {
        #[serde(default)]
        pub name: Option<String>,
        /// Name for the workspace's first tab (defaults to `탭 1`).
        #[serde(default)]
        pub tab_name: Option<String>,
        #[serde(default)]
        pub cwd: Option<String>,
    }

    #[derive(Debug, Serialize, Deserialize)]
    pub struct WorkspaceCreateResult {
        pub workspace: String,
        pub tab: String,
        pub pane: String,
    }

    /// `tab` accepts a full UUID or a short prefix (`t-3fa2c1` / `3fa2c1`).
    #[derive(Debug, Serialize, Deserialize)]
    pub struct TabRefParams {
        pub tab: String,
    }

    /// Open a tab. Every field is optional — `workspace` defaults to the active
    /// one and `name` to `탭 N` — so `amux tab new` can be called bare.
    #[derive(Debug, Default, Serialize, Deserialize)]
    pub struct TabNewParams {
        #[serde(default)]
        pub workspace: Option<String>,
        #[serde(default)]
        pub name: Option<String>,
    }

    #[derive(Debug, Serialize, Deserialize)]
    pub struct TabNewResult {
        pub tab: String,
        pub pane: String,
    }

    #[derive(Debug, Serialize, Deserialize)]
    pub struct TabRenameParams {
        pub tab: String,
        pub name: String,
    }

    #[derive(Debug, Serialize, Deserialize)]
    pub struct WorkspaceRefParams {
        pub workspace: String,
    }

    /// `pane` accepts a full UUID or a short prefix (`p-3fa2c1` / `3fa2c1`).
    #[derive(Debug, Serialize, Deserialize)]
    pub struct PaneRefParams {
        pub pane: String,
    }

    #[derive(Debug, Serialize, Deserialize)]
    pub struct PaneSplitParams {
        pub pane: String,
        pub axis: SplitAxis,
    }

    #[derive(Debug, Serialize, Deserialize)]
    pub struct PaneSplitResult {
        pub pane: String,
    }

    #[derive(Debug, Serialize, Deserialize)]
    pub struct SendTextParams {
        pub pane: String,
        pub text: String,
    }

    #[derive(Debug, Serialize, Deserialize)]
    pub struct SendKeysParams {
        pub pane: String,
        pub keys: Vec<String>,
    }

    #[derive(Debug, Serialize, Deserialize)]
    pub struct ReadScreenResult {
        pub text: String,
    }

    /// Kept for script compatibility: panes have no name, so this renames the
    /// tab the pane lives in.
    #[derive(Debug, Serialize, Deserialize)]
    pub struct PaneRenameParams {
        pub pane: String,
        pub name: String,
    }

    #[derive(Debug, Serialize, Deserialize)]
    pub struct WorkspaceRenameParams {
        pub workspace: String,
        pub name: String,
    }

    #[derive(Debug, Serialize, Deserialize)]
    pub struct NotifySetParams {
        pub pane: Option<String>,
        pub kind: crate::NotifyKind,
        pub title: Option<String>,
        pub body: Option<String>,
    }

    /// Pin/unpin the `done` (under review) status on a pane.
    #[derive(Debug, Serialize, Deserialize)]
    pub struct PaneSetDoneParams {
        pub pane: String,
        pub done: bool,
    }

    /// Tell amux which Claude conversation a pane is running. Sent by the
    /// Claude Code hooks via `amux notify --from-claude-hook`; `session: None`
    /// clears it.
    #[derive(Debug, Serialize, Deserialize)]
    pub struct PaneSetClaudeSessionParams {
        pub pane: String,
        #[serde(default)]
        pub session: Option<String>,
    }
}

/// tmux-style key name → bytes for the PTY (`Enter`, `C-c`, `Up`, ...).
/// Single non-special characters pass through literally.
pub fn key_to_bytes(key: &str) -> Option<Vec<u8>> {
    let bytes: Vec<u8> = match key {
        "Enter" | "CR" => b"\r".to_vec(),
        "Tab" => b"\t".to_vec(),
        "Escape" | "Esc" => b"\x1b".to_vec(),
        "Space" => b" ".to_vec(),
        "BSpace" | "Backspace" => b"\x7f".to_vec(),
        "Up" => b"\x1b[A".to_vec(),
        "Down" => b"\x1b[B".to_vec(),
        "Right" => b"\x1b[C".to_vec(),
        "Left" => b"\x1b[D".to_vec(),
        "Home" => b"\x1b[H".to_vec(),
        "End" => b"\x1b[F".to_vec(),
        "PageUp" | "PgUp" => b"\x1b[5~".to_vec(),
        "PageDown" | "PgDn" => b"\x1b[6~".to_vec(),
        "Delete" | "DC" => b"\x1b[3~".to_vec(),
        _ => {
            if let Some(c) = key.strip_prefix("C-").and_then(|r| {
                let mut chars = r.chars();
                match (chars.next(), chars.next()) {
                    (Some(c), None) => Some(c),
                    _ => None,
                }
            }) {
                // Ctrl-letter → control byte (C-c = 0x03).
                let upper = c.to_ascii_uppercase();
                if upper.is_ascii_uppercase() || ('@'..='_').contains(&upper) {
                    vec![(upper as u8) & 0x1f]
                } else {
                    return None;
                }
            } else if let Some(c) = key.strip_prefix("M-").and_then(|r| {
                let mut chars = r.chars();
                match (chars.next(), chars.next()) {
                    (Some(c), None) => Some(c),
                    _ => None,
                }
            }) {
                // Alt-letter → ESC prefix.
                let mut v = vec![0x1b];
                v.extend(c.to_string().into_bytes());
                v
            } else if key.chars().count() == 1 {
                key.as_bytes().to_vec()
            } else {
                return None;
            }
        }
    };
    Some(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn key_mapping() {
        assert_eq!(key_to_bytes("Enter").unwrap(), b"\r");
        assert_eq!(key_to_bytes("C-c").unwrap(), vec![0x03]);
        assert_eq!(key_to_bytes("Up").unwrap(), b"\x1b[A");
        assert_eq!(key_to_bytes("a").unwrap(), b"a");
        assert_eq!(key_to_bytes("M-f").unwrap(), b"\x1bf");
        assert!(key_to_bytes("NotAKey").is_none());
    }
}
