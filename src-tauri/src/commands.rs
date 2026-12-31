use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use amux_core::history::{projects_dir, Conversation, HistoryIndex, Hit};
use amux_core::session::{ResumePrefs, SavedSession, SessionSummary};
use amux_core::{Engine, NewTab};
use amux_protocol::{PaneId, Snapshot, SplitAxis, TabId, WorkspaceId};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::State;

type Eng<'a> = State<'a, Arc<Engine>>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[tauri::command]
pub fn get_snapshot(engine: Eng<'_>) -> Snapshot {
    engine.snapshot()
}

/// The Claude subscription usage amux's poller last wrote (`claude-usage.json`),
/// for the chat header's limit meter: the same numbers the terminal status
/// line reads from the same file. `None` until a poll has succeeded. Async so
/// the file read stays off the main thread.
#[tauri::command]
pub async fn claude_usage() -> Option<amux_core::usage::Usage> {
    amux_core::usage::read(&amux_core::usage::usage_path()?)
}

// -- previous session ---------------------------------------------------------

/// The session found on disk at launch, kept in memory for the restore offer.
///
/// Read exactly once, at startup, and never re-read: the autosave overwrites
/// the file as soon as the user opens their first workspace, and the offer has
/// to outlive that. Emptied after a successful restore, because restoring the
/// same session twice would duplicate every workspace in it.
pub struct PreviousSession(Mutex<Option<SavedSession>>);

impl PreviousSession {
    pub fn new(saved: Option<SavedSession>) -> Self {
        Self(Mutex::new(saved))
    }

    /// A poisoned lock means some other thread panicked mid-restore; treat it
    /// as "nothing on offer" rather than taking the whole app down with it.
    fn get(&self) -> Option<SavedSession> {
        self.0.lock().ok()?.clone()
    }

    fn consume(&self) {
        if let Ok(mut slot) = self.0.lock() {
            *slot = None;
        }
    }
}

/// What the previous session held, for the restore card and the palette entry.
/// `None` when there is nothing to restore.
#[tauri::command]
pub fn saved_session(previous: State<'_, PreviousSession>) -> Option<SessionSummary> {
    previous.get().map(|s| s.summary())
}

/// Rebuild the previous session's workspaces, tabs and splits in one go. The
/// panes are new shells opened in the directories the old ones were in; no
/// process or scrollback comes back. Returns how many workspaces were restored.
#[tauri::command]
pub fn restore_session(
    engine: Eng<'_>,
    previous: State<'_, PreviousSession>,
    cols: u16,
    rows: u16,
    prefs: Option<ResumePrefs>,
) -> Result<usize, String> {
    let Some(saved) = previous.get() else { return Ok(0) };
    // Absent prefs means the caller wants what amux always did: no `--effort`
    // flag, and the resume menu left for the person to answer.
    let prefs = prefs.unwrap_or_default();
    let restored = engine.restore_session(&saved, cols, rows, &prefs).map_err(err)?;
    previous.consume();
    Ok(restored)
}

// -- past conversations --------------------------------------------------------

/// The index of past Claude conversations behind "지난 대화 검색". Built on the
/// first search, then kept current by re-reading only what the transcripts
/// appended since. Both commands run on a blocking thread: the first build
/// reads every transcript once, and that must not stall the UI thread.
#[derive(Default)]
pub struct History(Arc<Mutex<HistoryIndex>>);

#[tauri::command]
pub async fn search_history(
    history: State<'_, History>,
    query: String,
    limit: usize,
) -> Result<Vec<Hit>, String> {
    let index = Arc::clone(&history.0);
    tauri::async_runtime::spawn_blocking(move || {
        let mut index = index.lock().map_err(err)?;
        if let Some(root) = projects_dir() {
            index.refresh(&root);
        }
        Ok(index.search(&query, limit))
    })
    .await
    .map_err(err)?
}

#[tauri::command]
pub async fn history_conversation(
    history: State<'_, History>,
    session: String,
) -> Result<Option<Conversation>, String> {
    let index = Arc::clone(&history.0);
    tauri::async_runtime::spawn_blocking(move || {
        let index = index.lock().map_err(err)?;
        Ok(index.conversation(&session))
    })
    .await
    .map_err(err)?
}

// -- workspaces --------------------------------------------------------------

#[tauri::command]
pub fn create_workspace(
    engine: Eng<'_>,
    name: Option<String>,
    tab_name: Option<String>,
    cols: u16,
    rows: u16,
) -> Result<WorkspaceId, String> {
    engine
        .create_workspace(name, tab_name, None, cols, rows)
        .map(|(ws, _tab, _pane)| ws)
        .map_err(err)
}

#[tauri::command]
pub fn close_workspace(engine: Eng<'_>, workspace: WorkspaceId) -> Result<(), String> {
    engine.close_workspace(workspace).map_err(err)
}

#[tauri::command]
pub fn focus_workspace(engine: Eng<'_>, workspace: WorkspaceId) -> Result<(), String> {
    engine.focus_workspace(workspace).map_err(err)
}

#[tauri::command]
pub fn rename_workspace(
    engine: Eng<'_>,
    workspace: WorkspaceId,
    name: String,
) -> Result<(), String> {
    engine.rename_workspace(workspace, name).map_err(err)
}

#[tauri::command]
pub fn move_workspace(
    engine: Eng<'_>,
    workspace: WorkspaceId,
    index: usize,
) -> Result<(), String> {
    engine.move_workspace(workspace, index).map_err(err)
}

/// `path` walks the split tree of one *tab*, so the tab has to come along —
/// the same path means a different divider in a different tab.
#[tauri::command]
pub fn set_ratio(
    engine: Eng<'_>,
    workspace: WorkspaceId,
    tab: TabId,
    path: Vec<bool>,
    ratio: f32,
) -> Result<(), String> {
    engine.set_ratio(workspace, tab, &path, ratio).map_err(err)
}

// -- tabs ---------------------------------------------------------------------

#[tauri::command]
pub fn new_tab(
    engine: Eng<'_>,
    workspace: WorkspaceId,
    name: Option<String>,
    cols: u16,
    rows: u16,
) -> Result<TabId, String> {
    engine
        .new_tab(workspace, name, cols, rows)
        .map(|(tab, _pane)| tab)
        .map_err(err)
}

/// `folder` as the person wrote it (`~`, `~/work`, `/srv/app/`), when there is
/// such a folder. Without the slash at the end: Claude Code has the folders the
/// person trusts by their names.
pub(crate) fn existing_folder(folder: &str) -> Result<PathBuf, String> {
    let folder = folder.trim();
    let path = match folder.strip_prefix('~') {
        Some(rest) if rest.is_empty() || rest.starts_with(['/', '\\']) => {
            amux_protocol::home_dir().ok_or("홈 폴더를 알 수 없습니다")?.join(rest.trim_start_matches(['/', '\\']))
        }
        _ => PathBuf::from(folder),
    };
    if path.is_absolute() && path.is_dir() {
        Ok(path.components().collect())
    } else {
        Err(format!("폴더가 없습니다: {folder}"))
    }
}

/// Whether the folder in a form is one (see [`existing_folder`]).
#[tauri::command]
pub async fn folder_exists(folder: String) -> bool {
    existing_folder(&folder).is_ok()
}

#[derive(serde::Serialize)]
pub struct OpenedTab {
    tab: TabId,
    pane: PaneId,
}

/// Open a tab in `folder` on `account`, in front (`show`) or behind what is on
/// screen. See `NewTab` for `workspace` and `notify_title`. Fails rather than
/// falling back to the home folder or to the person's own login.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn open_tab(
    engine: Eng<'_>,
    workspace: Option<String>,
    name: Option<String>,
    folder: String,
    account: Option<String>,
    show: bool,
    notify_title: Option<String>,
    cols: u16,
    rows: u16,
) -> Result<OpenedTab, String> {
    let cwd = Some(existing_folder(&folder)?);
    let wanted = account.clone();
    let tab = NewTab { workspace, name, cwd, account, show, notify_title };
    let (_, tab, pane) = engine.open_tab(tab, cols, rows).map_err(err)?;
    // An account that is gone leaves the pane on the own login.
    if *engine.pane(pane).map_err(err)?.claude_account.lock() != wanted {
        let _ = engine.close_tab(tab);
        return Err("그 Claude 계정을 쓸 수 없습니다".into());
    }
    Ok(OpenedTab { tab, pane })
}

#[tauri::command]
pub fn close_tab(engine: Eng<'_>, tab: TabId) -> Result<(), String> {
    engine.close_tab(tab).map_err(err)
}

#[tauri::command]
pub fn focus_tab(engine: Eng<'_>, tab: TabId) -> Result<(), String> {
    engine.focus_tab(tab).map_err(err)
}

#[tauri::command]
pub fn rename_tab(engine: Eng<'_>, tab: TabId, name: String) -> Result<(), String> {
    engine.rename_tab(tab, name).map_err(err)
}

#[tauri::command]
pub fn move_tab(engine: Eng<'_>, tab: TabId, index: usize) -> Result<(), String> {
    engine.move_tab(tab, index).map_err(err)
}

// -- panes --------------------------------------------------------------------

#[tauri::command]
pub fn split_pane(
    engine: Eng<'_>,
    pane: PaneId,
    axis: SplitAxis,
    cols: u16,
    rows: u16,
) -> Result<PaneId, String> {
    engine.split_pane(pane, axis, cols, rows).map_err(err)
}

#[tauri::command]
pub fn focus_pane(engine: Eng<'_>, pane: PaneId) -> Result<(), String> {
    engine.focus_pane(pane).map_err(err)
}

#[tauri::command]
pub fn rename_pane(engine: Eng<'_>, pane: PaneId, name: String) -> Result<(), String> {
    engine.rename_pane(pane, name).map_err(err)
}

/// Pin/unpin the `done` (under review) status — the pane toolbar's check button.
#[tauri::command]
pub fn set_pane_done(engine: Eng<'_>, pane: PaneId, done: bool) -> Result<(), String> {
    engine.set_pane_done(pane, done).map_err(err)
}

#[tauri::command]
pub fn move_pane(
    engine: Eng<'_>,
    pane: PaneId,
    target: PaneId,
    axis: SplitAxis,
    before: bool,
) -> Result<(), String> {
    engine.move_pane(pane, target, axis, before).map_err(err)
}

#[tauri::command]
pub fn clear_notification_history(engine: Eng<'_>) {
    engine.clear_notification_history()
}

#[tauri::command]
pub fn write_pane(engine: Eng<'_>, pane: PaneId, data: String) -> Result<(), String> {
    engine.write_pane(pane, data.as_bytes()).map_err(err)
}

#[tauri::command]
pub fn resize_pane(engine: Eng<'_>, pane: PaneId, cols: u16, rows: u16) -> Result<(), String> {
    engine.resize_pane(pane, cols, rows).map_err(err)
}

#[tauri::command]
pub fn close_pane(engine: Eng<'_>, pane: PaneId) -> Result<(), String> {
    engine.close_pane(pane).map_err(err)
}

/// Stream a pane's raw output bytes to the webview. The channel carries raw
/// binary frames (no JSON, no base64) — they arrive as ArrayBuffer in JS.
#[tauri::command]
pub fn pane_subscribe(
    engine: Eng<'_>,
    pane: PaneId,
    channel: Channel<InvokeResponseBody>,
) -> Result<(), String> {
    engine
        .subscribe_pane(
            pane,
            Box::new(move |chunk: &[u8]| {
                let _ = channel.send(InvokeResponseBody::Raw(chunk.to_vec()));
            }),
        )
        .map_err(err)
}
