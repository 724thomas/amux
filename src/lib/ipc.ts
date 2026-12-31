// Typed wrappers around Tauri commands. All engine mutations go through here.
import { invoke, Channel } from "@tauri-apps/api/core";
import { normPath } from "./chat/paths";

export type PaneId = string;
export type WorkspaceId = string;
export type TabId = string;
export type SplitAxis = "horizontal" | "vertical";

export interface PaneMeta {
  cwd: string | null;
  git_branch: string | null;
  listening_ports: number[];
  title: string | null;
  kitty_keyboard: boolean;
}

export interface PaneNotification {
  kind: "attention" | "done" | "progress" | "bell" | "idle";
  title: string | null;
  body: string | null;
}

/// `done` is the odd one out: the user pins it from the pane toolbar and no
/// automatic writer (hooks, bell, silence heuristic, focus) may overwrite it.
/// Being `done` IS the pin — there is no separate flag.
export type PaneStatus =
  | "processing"
  | "processed"
  | "idle"
  | "waiting"
  | "done";

/// A pane has no name of its own — the tab it belongs to is the named unit,
/// and every pane inside borrows that name (see `paneLabel` in state.svelte).
export interface PaneInfo {
  id: PaneId;
  workspace: WorkspaceId;
  tab: TabId;
  meta: PaneMeta;
  notification: PaneNotification | null;
  status: PaneStatus;
  exited: boolean;
  /** Id of the Claude Code conversation running here, reported by the hooks.
   *  Saved with the layout so a restore can bring the conversation back. */
  claude_session: string | null;
  /** The added Claude account this pane runs Claude on; null: the person's own
   *  login (see accounts.svelte.ts). */
  claude_account: string | null;
  /** A structured Claude chat covers this pane's terminal (see chat/). */
  chat?: boolean;
}

export type LayoutNode =
  | { type: "leaf"; pane: PaneId }
  | {
      type: "split";
      axis: SplitAxis;
      ratio: number;
      first: LayoutNode;
      second: LayoutNode;
    };

/// One tab = one named screen with its own split tree. Exactly one tab per
/// workspace is on screen; the rest stay mounted and hidden.
export interface TabInfo {
  id: TabId;
  name: string;
  layout: LayoutNode;
  active_pane: PaneId | null;
}

export interface WorkspaceInfo {
  id: WorkspaceId;
  name: string;
  tabs: TabInfo[];
  active_tab: TabId | null;
}

export interface NotificationEntry {
  pane: PaneId;
  tab_name: string;
  kind: PaneNotification["kind"];
  title: string | null;
  body: string | null;
  at_ms: number;
}

export interface Snapshot {
  workspaces: WorkspaceInfo[];
  panes: PaneInfo[];
  active_workspace: WorkspaceId | null;
  notifications: NotificationEntry[];
}

export const getSnapshot = () => invoke<Snapshot>("get_snapshot");

// -- previous session ----------------------------------------------------------

/// What the last run left on disk. amux mirrors the *arrangement* (workspace
/// names, tab names, split shape, each pane's directory) to
/// `~/.config/amux/session.json` every second, so an unexpected exit costs the
/// shells but not the layout.
export interface SessionSummary {
  workspaces: number;
  tabs: number;
  panes: number;
  /** Unix epoch milliseconds of the last autosave. */
  saved_at_ms: number;
}

/** The previous session's size, or null when there is nothing to restore. */
export const savedSession = () => invoke<SessionSummary | null>("saved_session");

/** How a restore should answer Claude Code's "resume from a summary, or the
 *  full session?" menu on every pane it brings back. `ask` leaves the menu
 *  alone for the person to answer, which is what amux did before this existed. */
export type ResumeMode = "ask" | "full" | "summary";

/** Choices made once on the restore card and applied to every Claude pane. */
export interface ResumePrefs {
  /** Level for `claude --effort`, or null to leave it to the user's
   *  `~/.claude/settings.json`. */
  effort: string | null;
  mode: ResumeMode;
}

/// Rebuild the previous session's workspaces, tabs and splits in one call.
/// The panes come back as fresh shells in the directories they were in —
/// running processes and scrollback do not survive. Returns how many
/// workspaces were restored.
export const restoreSession = (prefs: ResumePrefs, cols = 80, rows = 24) =>
  invoke<number>("restore_session", { cols, rows, prefs });

// -- past conversations ---------------------------------------------------------

/// A Claude conversation that matched "지난 대화 검색" (or, for an empty query,
/// one of the most recent). Read from the transcripts Claude Code keeps under
/// `~/.claude/projects`; only what was typed and answered is indexed.
export interface HistoryHit {
  session: string;
  title: string | null;
  cwd: string | null;
  branch: string | null;
  /** ISO-8601 UTC of the conversation's last message. */
  last_ts: string | null;
  /** How many messages contain every search term. */
  matches: number;
  /** Index into the conversation's messages of the first match. */
  first_match: number | null;
  /** The first match with a little context, on one line. */
  snippet: string | null;
}

export interface HistoryMessage {
  role: "user" | "assistant";
  ts: string | null;
  text: string;
}

export interface HistoryConversation {
  session: string;
  title: string | null;
  cwd: string | null;
  branch: string | null;
  messages: HistoryMessage[];
}

/// Case-insensitive; every whitespace-separated term must appear in one
/// message. An empty query lists the most recent conversations.
export const searchHistory = (query: string, limit = 50) =>
  invoke<HistoryHit[]>("search_history", { query, limit });

export const historyConversation = (session: string) =>
  invoke<HistoryConversation | null>("history_conversation", { session });

// -- workspaces ---------------------------------------------------------------

/** `tabName` names the workspace's first tab; blank falls back to `탭 1`. */
export const createWorkspace = (name?: string, tabName?: string, cols = 80, rows = 24) =>
  invoke<WorkspaceId>("create_workspace", {
    name: name ?? null,
    tabName: tabName ?? null,
    cols,
    rows,
  });

export const closeWorkspace = (workspace: WorkspaceId) =>
  invoke<void>("close_workspace", { workspace });

export const focusWorkspace = (workspace: WorkspaceId) =>
  invoke<void>("focus_workspace", { workspace });

export const renameWorkspace = (workspace: WorkspaceId, name: string) =>
  invoke<void>("rename_workspace", { workspace, name });

export const moveWorkspace = (workspace: WorkspaceId, index: number) =>
  invoke<void>("move_workspace", { workspace, index });

/** `path` addresses a divider inside ONE tab's tree — the tab is not optional. */
export const setRatio = (
  workspace: WorkspaceId,
  tab: TabId,
  path: boolean[],
  ratio: number,
) => invoke<void>("set_ratio", { workspace, tab, path, ratio });

// -- tabs -----------------------------------------------------------------------

export const newTab = (workspace: WorkspaceId, name?: string, cols = 80, rows = 24) =>
  invoke<TabId>("new_tab", { workspace, name: name ?? null, cols, rows });

export interface OpenTab {
  /** The first workspace of this name, made when there is none; null: the one on screen. */
  workspace?: string | null;
  name?: string;
  /** `~/work` or absolute. */
  folder: string;
  account: AccountId;
  /** In front; false: behind what is on screen, which stays as it is. */
  show: boolean;
  /** Only for a scheduled run: what its notifications are titled. Until
   *  `scheduleAlert` tells that it is over, the hooks announce nothing and the
   *  tab stays `processing`. */
  notifyTitle?: string;
}
/** Open a tab in a folder of its own. Fails when the folder or the account is gone. */
export const openTab = (t: OpenTab, cols = 80, rows = 24) =>
  invoke<{ tab: TabId; pane: PaneId }>("open_tab", {
    workspace: t.workspace ?? null,
    name: t.name ?? null,
    folder: t.folder,
    account: t.account,
    show: t.show,
    notifyTitle: t.notifyTitle ?? null,
    cols,
    rows,
  });
/** Whether there is such a folder (`~/work` or absolute). */
export const folderExists = (folder: string) => invoke<boolean>("folder_exists", { folder });

export const closeTab = (tab: TabId) => invoke<void>("close_tab", { tab });

export const focusTab = (tab: TabId) => invoke<void>("focus_tab", { tab });

export const renameTab = (tab: TabId, name: string) =>
  invoke<void>("rename_tab", { tab, name });

export const moveTab = (tab: TabId, index: number) =>
  invoke<void>("move_tab", { tab, index });

// -- panes ----------------------------------------------------------------------

export const splitPane = (pane: PaneId, axis: SplitAxis, cols = 80, rows = 24) =>
  invoke<PaneId>("split_pane", { pane, axis, cols, rows });

export const focusPane = (pane: PaneId) => invoke<void>("focus_pane", { pane });

export const renamePane = (pane: PaneId, name: string) =>
  invoke<void>("rename_pane", { pane, name });

/** Pin (`done = true`) or release the "finished, under review" status. */
export const setPaneDone = (pane: PaneId, done: boolean) =>
  invoke<void>("set_pane_done", { pane, done });

export const movePane = (pane: PaneId, target: PaneId, axis: SplitAxis, before: boolean) =>
  invoke<void>("move_pane", { pane, target, axis, before });

export const clearNotificationHistory = () =>
  invoke<void>("clear_notification_history");

export const writePane = (pane: PaneId, data: string) =>
  invoke<void>("write_pane", { pane, data });

export const resizePane = (pane: PaneId, cols: number, rows: number) =>
  invoke<void>("resize_pane", { pane, cols, rows });

export const closePane = (pane: PaneId) => invoke<void>("close_pane", { pane });

/** Subscribe to a pane's raw output bytes. Returns the channel (keep it alive). */
export function subscribePane(
  pane: PaneId,
  onData: (chunk: Uint8Array) => void,
): Channel<ArrayBuffer> {
  const channel = new Channel<ArrayBuffer>();
  channel.onmessage = (buf) => onData(new Uint8Array(buf));
  void invoke("pane_subscribe", { pane, channel });
  return channel;
}

// --- Structured Claude chat ----------------------------------------------------
// The app runs `claude -p` with JSON lines on stdin/stdout per chat pane and
// relays every line as a `chat:event`; see src-tauri/src/chat.rs.

export interface ChatEventPayload {
  pane: PaneId;
  /** Which spawn of the pane's chat this belongs to (restarts get a new one). */
  gen: number;
  /** `line` = one JSON line from Claude, `stderr` = a log line, `exit` = gone. */
  kind: "line" | "stderr" | "exit";
  data: string;
}

export interface ChatStartOptions {
  model?: string | null;
  permissionMode?: string | null;
  /** Conversation id to continue (`claude --resume`). */
  resume?: string | null;
  /** `claude --effort` (low, medium, high, xhigh, max); null: Claude's own. */
  effort?: string | null;
  /** `claude --name` for a new conversation (ignored with `resume`). */
  name?: string | null;
}

export const chatStart = (pane: PaneId, opts: ChatStartOptions = {}) =>
  invoke<number>("chat_start", {
    pane,
    model: opts.model ?? null,
    permissionMode: opts.permissionMode ?? null,
    resume: opts.resume ?? null,
    effort: opts.effort ?? null,
    name: opts.name ?? null,
  });

/** Begin a new conversation named `name` in Claude Code's own UI (hidden),
 *  so `claude --resume` lists it; its session id, or null when the chat must
 *  start one itself (src-tauri/src/named.rs). */
export const chatNamedSession = (pane: PaneId, name: string) =>
  invoke<string | null>("chat_named_session", { pane, name });

/** GitHub `main` against the commit this build came from (src-tauri/src/update.rs). */
export interface UpdateInfo {
  latest_commit: string;
  latest_date: string | null;
  latest_version: string | null;
  /** Commits on `main` this build lacks; null when the build's commit is not on GitHub. */
  new_commits: number | null;
  /** Commits in this build that `main` lacks. */
  local_only: number | null;
  /** Newest of the new commits' titles, newest first. */
  titles: string[];
}

export const updateCheck = (commit: string | null) => invoke<UpdateInfo>("update_check", { commit });

export const chatWrite = (pane: PaneId, gen: number, line: string) =>
  invoke<void>("chat_write", { pane, gen, line });

export const chatStop = (pane: PaneId) => invoke<void>("chat_stop", { pane });
/** Close the chat and give its conversation back to the terminal: `claude
 *  --resume <session>` is typed at the shell once the chat's Claude is gone.
 *  True when it typed (false: the shell was busy, or no transcript). */
export const chatHandback = (pane: PaneId, session: string) =>
  invoke<boolean>("chat_handback", { pane, session });

/** Generation of the chat process running in `pane`, if any. */
export const chatRunning = (pane: PaneId) => invoke<number | null>("chat_running", { pane });

// ---- a chat's working folder (src-tauri/src/workdir.rs), all read-only ----

export interface WorkRoot {
  /** The git repository's top folder, or the chat's folder outside git. */
  root: string;
  git: boolean;
  branch: string | null;
}

export interface WorkEntry {
  name: string;
  dir: boolean;
}

export type WorkChangeStatus = "modified" | "added" | "deleted" | "renamed" | "copied" | "new" | "conflict";

export interface WorkChange {
  /** Relative to the root, `/`-separated. */
  path: string;
  status: WorkChangeStatus;
  from: string | null;
  added: number | null;
  removed: number | null;
}

export interface WorkFile {
  kind: "text" | "binary" | "missing";
  text: string;
  truncated: boolean;
  size: number;
}

export const workRoot = (cwd: string) =>
  invoke<WorkRoot>("work_root", { cwd }).then((r) => ({ ...r, root: normPath(r.root) }));
/** One folder level; `rel` "" is the root. */
export const workList = (root: string, rel: string, git: boolean) =>
  invoke<WorkEntry[]>("work_list", { root, rel, git });
export const workStatus = (root: string) => invoke<WorkChange[]>("work_status", { root });
export const workRead = (root: string, rel: string) => invoke<WorkFile>("work_read", { root, rel });
/** The file as of the last commit; `missing` when it is not in it. */
export const workHead = (root: string, rel: string) => invoke<WorkFile>("work_head", { root, rel });

// -- files pop-out window (src-tauri/src/popout.rs) --------------------------

/** The main window's look, for the pop-out window to match. */
export interface Look {
  theme: string;
  fontSize: number;
}
export interface PopoutState {
  /** Panes whose files panel is in the pop-out window, in the order they came. */
  panes: PaneId[];
  look: Look | null;
}
/** Move a pane's files panel into the pop-out window (`out`) or back. */
/** `focus` false: open or keep the window without taking the keyboard. */
export const filesPop = (pane: PaneId, out: boolean, look: Look | null, focus = true) =>
  invoke<PopoutState>("files_pop", { pane, out, look, focus });
export const filesState = () => invoke<PopoutState>("files_state");
export const filesLook = (look: Look) => invoke<void>("files_look", { look });

// -- subagents of the Claude in a pane (src-tauri/src/subagents.rs) ----------

/** A live Claude Code process found under a terminal pane's shell. */
export interface ClaudeLink {
  session: string;
  pid: number;
  /** It is working (not waiting for the person). */
  busy: boolean;
  /** The registry's status as written ("idle" while it waits for input). */
  status: string;
  /** When the process started (ms since the epoch). */
  started_ms: number;
}
/** One subagent's transcript file and what its meta file says. */
export interface AgentFile {
  id: string;
  agent_type: string | null;
  description: string | null;
  tool_use_id: string | null;
  finished: boolean;
  /** The person stopped it (its meta has `stoppedByUser`, no `finished`). */
  stopped: boolean;
  has_meta: boolean;
  size: number;
  created_ms: number;
  modified_ms: number;
}
/** What a subagent card shows of one transcript line. */
export type SubEntry =
  | { k: "prompt"; text: string; ts: string }
  | { k: "text"; text: string; ts: string }
  | { k: "tool"; id: string; name: string; input: Record<string, unknown> | null; ts: string }
  | { k: "result"; id: string; err: boolean; text: string; ts: string };
export interface SubChunk {
  items: SubEntry[];
  next: number;
  size: number;
  /** The file was rewritten: what was read before is void. */
  reset: boolean;
}
/** Pane id -> the Claude Code running in that terminal pane. */
export const claudeLinks = () => invoke<Record<PaneId, ClaudeLink> | null>("claude_links");
export const subagentsList = (session: string) => invoke<AgentFile[]>("subagents_list", { session });
export const subagentRead = (session: string, agent: string, from: number) =>
  invoke<SubChunk>("subagent_read", { session, agent, from });
/** The person's prompts added to the main transcript since `from` (null: just find its end). */
export const sessionPrompts = (session: string, from: number | null) =>
  invoke<{ count: number; next: number }>("session_prompts", { session, from });

// -- one conversation between a pane's terminal and its chat (src-tauri/src/handoff.rs)

/** The Claude Code running under this pane's shell right now. */
export const termClaudeLink = (pane: PaneId) => invoke<ClaudeLink | null>("term_claude_link", { pane });
/** End it (only while it waits for input and still runs `session`); resolves once it is gone. */
export const termClaudeEnd = (pane: PaneId, session: string) => invoke<void>("term_claude_end", { pane, session });
/** The conversation so far, as the chat draws it above its own turns. */
export interface SessionHistory {
  entries: SubEntry[];
  /** Earlier entries left out. */
  omitted: number;
  /** Compacted: what came before is only a summary to Claude now. */
  compacted: boolean;
  /** The last reply's model and API usage, to show how full the context is
   *  before the chat's own first reply. */
  lastReply: { model?: string; usage?: Record<string, unknown> } | null;
}
export const sessionHistory = (session: string) => invoke<SessionHistory>("session_history", { session });

// -- Claude subscription usage (crates/amux-core/src/usage.rs)

/** One limit window, as Claude Code hands a status line. */
export interface UsageWindow {
  /** 0 to 100. */
  used_percentage: number;
  /** Unix epoch seconds when it resets. */
  resets_at: number | null;
}
export interface ClaudeUsage {
  /** Unix epoch seconds of the fetch: an old file means amux stopped polling. */
  fetched_at: number;
  five_hour: UsageWindow | null;
  seven_day: UsageWindow | null;
}
/** What amux's poller last fetched (every five minutes), the file the
 *  terminal status line reads too; null before the first success. */
export const claudeUsage = () => invoke<ClaudeUsage | null>("claude_usage");

// -- Claude accounts (src-tauri/src/accounts.rs). `null` is the person's own login.

export type AccountId = string | null;

export interface ClaudeAccount {
  id: AccountId;
  /** The person's own word for it, never made from the email. */
  name: string;
  /** A key of `ACCOUNT_COLORS` (accounts.svelte.ts). */
  color: string;
  /** Who it is signed in as; null: signed out, or (own login) not asked yet. */
  login: { email: string; org: string; plan: string } | null;
  usage: ClaudeUsage | null;
  /** The name of an earlier account in the list with the same login. */
  same_as: string | null;
}
export interface AccountsState {
  /** False where accounts do not work (Windows). */
  supported: boolean;
  /** The person's own login first, then the added ones. */
  accounts: ClaudeAccount[];
  /** Where new workspaces start. */
  default: AccountId;
  /** `from>to` pairs the person agreed to send conversations between; the own
   *  login is `main` here. */
  approved: string[];
}
export const accountsState = () => invoke<AccountsState>("accounts_state");
/** Ask Claude Code who the account is signed in as. */
export const accountsCheck = (account: AccountId) => invoke<AccountsState>("accounts_check", { account });
/** The same list with usage at most a minute old (starts `claude` per account). */
export const accountsUsage = () => invoke<AccountsState>("accounts_usage");
export const accountsAdd = (name: string, color: string) => invoke<string>("accounts_add", { name, color });
export const accountsRename = (account: AccountId, name: string) =>
  invoke<AccountsState>("accounts_rename", { account, name });
export const accountsSetColor = (account: AccountId, color: string) =>
  invoke<AccountsState>("accounts_set_color", { account, color });
export const accountsSetDefault = (account: AccountId) =>
  invoke<AccountsState>("accounts_set_default", { account });
/** Open a tab on the account with `claude auth login` typed in it. */
export const accountsLogin = (account: string, workspace: WorkspaceId | null, cols = 80, rows = 24) =>
  invoke<PaneId>("accounts_login", { account, workspace, cols, rows });
/** The second answer: Anthropic knows that the login was signed out. */
export const accountsRemove = (account: string) => invoke<[AccountsState, boolean]>("accounts_remove", { account });
/** Put a chat's pane on an account, `session` coming along (the person agreed).
 *  The chat has to be started again after. */
export const chatAccount = (pane: PaneId, account: AccountId, session: string | null) =>
  invoke<void>("chat_account", { pane, account, session });
/** The same for a terminal pane: the Claude running `session` there ends and
 *  goes on on the account; without one, only the shell changes over. */
export const termAccount = (pane: PaneId, account: AccountId, session: string | null) =>
  invoke<void>("term_account", { pane, account, session });

// -- scheduled runs (src-tauri/src/schedule.rs), run by schedules.svelte.ts

/** The file, and whether this amux is the one to run what is in it. */
export const schedulesLoad = () => invoke<{ owner: boolean; data: unknown; note: string }>("schedules_load");
export const schedulesSave = (data: unknown) => invoke<void>("schedules_save", { data });
/** Run a schedule's command. `out`: all it printed; `why`: why it failed. */
export const scheduleCommand = (command: string, folder: string) =>
  invoke<{ ok: boolean; out: string; why: string }>("schedule_command", { command, folder });
/** A run is over: tell of it on its tab, as `kind` (null: the person ended it,
 *  nothing to tell) and under the name that tab was opened with. Without a tab
 *  (`pane` null) it went wrong, and `title` and `body` go to the desktop. */
export const scheduleAlert = (pane: PaneId | null, kind: "done" | "attention" | null, title: string, body: string) =>
  invoke<void>("schedule_alert", { pane, kind, title, body });

// -- work folders, `git worktree` (src-tauri/src/worktrees.rs)

export interface WorkRepo {
  /** The main folder. */
  path: string;
  name: string;
  /** The branch work ends up in: chosen, else guessed. */
  base: string | null;
  /** What else it could be, most recent commit first. */
  branches: string[];
}
export type WorkTreeWhy =
  | { kind: "merged"; base: string }
  | { kind: "content"; base: string }
  | { kind: "pushed" }
  | { kind: "locked"; ours: boolean; reason: string }
  | { kind: "busy"; what: string }
  | { kind: "open" }
  | { kind: "nested" }
  | { kind: "recent"; minutes: number }
  | { kind: "changes" }
  /** `tip`: the last of them, for a branch that saves them. */
  | { kind: "left"; count: number; tip: string }
  | { kind: "commits" }
  | { kind: "unknown"; error: string };
export interface WorkTree {
  path: string;
  name: string;
  /** `WorkRepo.path`. */
  repo: string;
  branch: string | null;
  /** 지워도 됨, 확인하고 지우기, 남겨 둠. */
  verdict: "free" | "check" | "keep";
  why: WorkTreeWhy;
  /** Files that are not as they were committed, new ones too. */
  changes: number;
  /** Commits that are only on this computer. */
  commits: number;
  changed_ms: number;
}
/** Something git does not track; a folder ends in `/`. */
export interface LooseFile {
  path: string;
  bytes: number;
  /** How many files that is. */
  files: number;
  /** When the last of them changed. */
  changed_ms: number;
}
export interface WorkTreeContents {
  /** What the disk gets back. */
  freed: number;
  /** Tools make these again. */
  rebuilt: LooseFile[];
  /** Nobody does. */
  lost: LooseFile[];
}
export const worktreesList = (roots: string[], bases: Record<string, string>) =>
  invoke<{ repos: WorkRepo[]; trees: WorkTree[] }>("worktrees_list", { roots, bases });
/** Slow for a big folder. */
export const worktreeContents = (path: string) => invoke<WorkTreeContents>("worktree_contents", { path });
/** `agreed`: the `lost` the person saw. Refused when anything changed since. */
export const worktreeRemove = (path: string, base: string | null, agreed: LooseFile[]) =>
  invoke<void>("worktree_remove", { path, base, agreed });
/** 늘 남겨 둠 (git's lock on the folder), or 풀기. */
export const worktreeKeep = (path: string, keep: boolean) => invoke<void>("worktree_keep", { path, keep });
