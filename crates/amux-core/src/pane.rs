//! One pane = one PTY + one shell + one server-side terminal state.
//!
//! Lifecycle: `Pane::spawn` opens a PTY, starts the shell, and launches a
//! dedicated reader thread. Every output chunk is fed to the terminal state
//! machine first (so `read_screen` is always current), appended to a bounded
//! raw tail buffer (best-effort replay for late subscribers), and finally
//! handed to the registered output sink (the Tauri layer's IPC channel).

use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;

use amux_protocol::{env_keys, PaneId, PaneMeta, PaneNotification, PaneStatus, TabId, WorkspaceId};
use parking_lot::Mutex;
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};

use crate::accounts::Env;
use crate::osc::{OscDetector, OscEvent};
use crate::term_state::TermState;

/// Receives raw output bytes; registered by the UI layer per pane.
pub type OutputSink = Box<dyn Fn(&[u8]) + Send + Sync>;

const READ_BUF: usize = 64 * 1024;
/// Cap for the raw replay buffer; old bytes are dropped from the front.
const TAIL_CAP: usize = 512 * 1024;
/// Output this soon after user input is echo / prompt repaint, not work —
/// it must not flip the pane to `processing` (e.g. typing into Claude's
/// input box redraws the whole prompt on every keystroke).
const ECHO_WINDOW: std::time::Duration = std::time::Duration::from_millis(1500);

pub struct Pane {
    pub id: PaneId,
    pub workspace: WorkspaceId,
    /// The tab this pane is a leaf of. Mutable because a pane can be moved
    /// between tabs; the name the user sees lives on that tab, not here.
    pub tab: Mutex<TabId>,
    master: Mutex<Box<dyn MasterPty + Send>>,
    writer: Mutex<Box<dyn Write + Send>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
    pub term: TermState,
    sink: Arc<Mutex<Option<OutputSink>>>,
    tail: Arc<Mutex<Vec<u8>>>,
    exited: Arc<AtomicBool>,
    /// Root PID of the spawned shell (for the metadata sweeper's process walk).
    child_pid: Option<u32>,
    pub meta: Mutex<PaneMeta>,
    pub notification: Mutex<Option<PaneNotification>>,
    /// Work-output activity for status detection (read by the sweeper).
    /// Output arriving right after user input is echo/repaint, not work,
    /// and is not recorded here (see `ECHO_WINDOW`).
    pub activity: Mutex<Activity>,
    /// When the user last typed/pasted into this pane.
    pub last_input: Mutex<std::time::Instant>,
    /// Work status state machine (driven by the sweeper + focus events).
    pub status: Mutex<PaneStatus>,
    /// Set when a waiting-for-input signal (hook/bell) arrives; cleared by
    /// the sweeper once output resumes after that instant.
    pub waiting_since: Mutex<Option<std::time::Instant>>,
    /// True once lifecycle hooks (progress/done) drive this pane's status —
    /// the silence heuristic then stands down (TUIs like Claude Code repaint
    /// constantly, so silence never happens). Reset when the app exits.
    pub hook_managed: std::sync::atomic::AtomicBool,
    /// A Claude turn is in flight (between a turn-starting `progress` and the
    /// `done` that ends it). Mid-turn `attention` is a real permission/input
    /// request → waiting; `attention` after the turn ended is Claude's idle
    /// "waiting for your input" notification and must not override `processed`.
    pub turn_active: std::sync::atomic::AtomicBool,
    /// When the last `done` landed. A `progress` arriving within a short grace
    /// window after it is a same-turn straggler (hooks are fire-and-forget, so
    /// the final PostToolUse can be delivered just after Stop) and must not
    /// resurrect `processing`.
    pub last_done_at: Mutex<Option<std::time::Instant>>,
    /// The Claude Code conversation running in this pane, reported by the
    /// hooks (`amux notify --from-claude-hook`, which reads `session_id` off
    /// the hook payload). Saved with the layout so a restore can hand the pane
    /// back the same conversation instead of a bare shell. Deliberately NOT in
    /// `PaneMeta`: the metadata sweeper rebuilds that struct wholesale from
    /// /proc every second and would wipe it.
    pub claude_session: Mutex<Option<String>>,
    /// The added Claude account this pane runs Claude on (`crate::accounts`),
    /// `None` for the person's own login.
    pub claude_account: Mutex<Option<String>>,
    /// The account the pane's *shell* has in its environment. It differs from
    /// `claude_account` when the pane changed accounts while some program ran
    /// at the shell, until amux types there again (`Engine::type_claude`).
    pub shell_account: Mutex<Option<String>>,
    /// A structured Claude chat (a `claude -p` stream-json child the app
    /// layer runs) has taken over this pane's view. Its shell stays idle, so
    /// the status sweeper must treat the chat as the running app: otherwise
    /// it sees "foreground is the shell" and resolves every hook-set
    /// processing/waiting status straight back to idle.
    pub chat: AtomicBool,
    /// A turn of that chat is on, by what goes to its Claude and comes from it.
    /// `turn_active` is also set by what goes on between two turns: a subagent in
    /// the background was allowed to do something, or has done it.
    pub chat_turn: AtomicBool,
    /// The sweeper saw the hook-managed app gone for one tick while a turn was
    /// in flight. A process snapshot can fail for a tick and make a live app
    /// look exited, so the mid-turn verdict waits for a second tick.
    pub exit_seen: AtomicBool,
    /// Claude ended while a turn was in flight (crash, kill, or an exit whose
    /// SessionEnd hook never arrived) on a pane the user wasn't looking at.
    /// Keeps the pane `waiting` until the user looks or something runs again.
    pub ended_mid_turn: AtomicBool,
    /// Epoch ms of the first mid-turn permission/input request that has not
    /// been answered yet (0 = none). Unlike the `waiting` chip, merely looking
    /// at the pane does not clear it: only Claude moving on does.
    pub unanswered_since_ms: AtomicU64,
    /// While a scheduled run is on in this pane: the schedule's name. It titles
    /// the notifications instead of what the hook or the chat calls them
    /// ("Claude Code"). `Engine::run_ended` takes it.
    pub notify_title: Mutex<Option<String>>,
}

#[derive(Clone, Copy)]
pub struct Activity {
    pub last_output: std::time::Instant,
    /// Start of the current output burst (gaps > 2s start a new burst).
    pub burst_start: std::time::Instant,
}

impl Default for Activity {
    fn default() -> Self {
        let now = std::time::Instant::now();
        Self { last_output: now, burst_start: now }
    }
}

impl Pane {
    pub fn spawn(
        id: PaneId,
        workspace: WorkspaceId,
        tab: TabId,
        cols: u16,
        rows: u16,
        cwd: Option<std::path::PathBuf>,
        account: Option<(String, Env)>,
        on_exit: impl FnOnce() + Send + 'static,
        on_osc: impl Fn(OscEvent) + Send + 'static,
    ) -> anyhow::Result<Arc<Self>> {
        let pty = native_pty_system().openpty(PtySize {
            rows: rows.max(2),
            cols: cols.max(2),
            pixel_width: 0,
            pixel_height: 0,
        })?;

        // Default shell per OS.
        #[cfg(not(windows))]
        let mut cmd = {
            // Honour $SHELL and start a login shell so the user's profile
            // (PATH, aliases) is loaded, exactly as a real terminal would.
            let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".into());
            let mut cmd = CommandBuilder::new(&shell);
            cmd.arg("-l");
            cmd
        };
        #[cfg(windows)]
        let mut cmd = {
            // Windows has no $SHELL. PowerShell ships with every Windows 10/11
            // and CreateProcess resolves it via PATH. `AMUX_SHELL` overrides it
            // (e.g. set it to `pwsh.exe` for PowerShell 7, or `cmd.exe`).
            let shell = std::env::var("AMUX_SHELL").unwrap_or_else(|_| "powershell.exe".into());
            CommandBuilder::new(shell)
        };

        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        cmd.env(env_keys::PANE_ID, id.to_string());
        cmd.env(env_keys::WORKSPACE_ID, workspace.to_string());
        cmd.env(env_keys::SOCKET, amux_protocol::default_socket_name());
        // What the tests type is not for the person's own history.
        #[cfg(test)]
        cmd.env("HISTFILE", "/dev/null");
        let (account, env) = account.unzip();
        for (key, value) in env.into_iter().flatten() {
            match value {
                Some(value) => cmd.env(key, value),
                None => cmd.env_remove(key),
            }
        }
        let cwd = cwd
            .or_else(|| std::env::var_os("HOME").map(Into::into))
            .or_else(|| std::env::var_os("USERPROFILE").map(Into::into))
            .unwrap_or_else(|| ".".into());
        cmd.cwd(cwd);

        let mut child = pty.slave.spawn_command(cmd)?;
        drop(pty.slave);

        let killer = child.clone_killer();
        let child_pid = child.process_id();
        let mut reader = pty.master.try_clone_reader()?;
        let writer = pty.master.take_writer()?;

        let pane = Arc::new(Self {
            id,
            workspace,
            tab: Mutex::new(tab),
            master: Mutex::new(pty.master),
            writer: Mutex::new(writer),
            killer: Mutex::new(killer),
            term: TermState::new(cols, rows),
            sink: Arc::new(Mutex::new(None)),
            tail: Arc::new(Mutex::new(Vec::new())),
            exited: Arc::new(AtomicBool::new(false)),
            child_pid,
            meta: Mutex::new(PaneMeta::default()),
            notification: Mutex::new(None),
            activity: Mutex::new(Activity::default()),
            last_input: Mutex::new(std::time::Instant::now()),
            status: Mutex::new(PaneStatus::default()),
            waiting_since: Mutex::new(None),
            hook_managed: std::sync::atomic::AtomicBool::new(false),
            turn_active: std::sync::atomic::AtomicBool::new(false),
            last_done_at: Mutex::new(None),
            claude_session: Mutex::new(None),
            claude_account: Mutex::new(account.clone()),
            shell_account: Mutex::new(account),
            chat: AtomicBool::new(false),
            chat_turn: AtomicBool::new(false),
            exit_seen: AtomicBool::new(false),
            ended_mid_turn: AtomicBool::new(false),
            unanswered_since_ms: AtomicU64::new(0),
            notify_title: Mutex::new(None),
        });

        // Reader thread: PTY → term state → tail buffer → sink.
        {
            let pane = Arc::clone(&pane);
            std::thread::Builder::new()
                .name(format!("pty-read-{}", id.short()))
                .spawn(move || {
                    let mut buf = vec![0u8; READ_BUF];
                    let mut osc = OscDetector::default();
                    loop {
                        match reader.read(&mut buf) {
                            Ok(0) | Err(_) => break,
                            Ok(n) => {
                                let chunk = &buf[..n];
                                {
                                    let now = std::time::Instant::now();
                                    let echo =
                                        now.duration_since(*pane.last_input.lock()) < ECHO_WINDOW;
                                    if !echo {
                                        let mut activity = pane.activity.lock();
                                        if now.duration_since(activity.last_output)
                                            > std::time::Duration::from_secs(2)
                                        {
                                            activity.burst_start = now;
                                        }
                                        activity.last_output = now;
                                    }
                                }
                                // Terminal replies (kitty keyboard mode reports)
                                // go straight back to the application.
                                for reply in pane.term.advance(chunk) {
                                    let _ = pane.write(reply.as_bytes());
                                }
                                for event in osc.advance(chunk) {
                                    on_osc(event);
                                }
                                // Lock order sink → tail (same as set_sink) so a
                                // concurrent subscribe can't replay a chunk that
                                // is also about to be sent live.
                                let sink = pane.sink.lock();
                                {
                                    let mut tail = pane.tail.lock();
                                    tail.extend_from_slice(chunk);
                                    let len = tail.len();
                                    if len > TAIL_CAP {
                                        tail.drain(..len - TAIL_CAP);
                                    }
                                }
                                if let Some(sink) = &*sink {
                                    sink(chunk);
                                }
                            }
                        }
                    }
                })?;
        }

        // Waiter thread: reap the child so it never zombies, then notify.
        {
            let exited = Arc::clone(&pane.exited);
            std::thread::Builder::new()
                .name(format!("pty-wait-{}", id.short()))
                .spawn(move || {
                    let _ = child.wait();
                    exited.store(true, Ordering::SeqCst);
                    on_exit();
                })?;
        }

        Ok(pane)
    }

    /// Raw write (terminal protocol replies). User input goes through
    /// `write_input` so the echo window can tell typing apart from work.
    pub fn write(&self, data: &[u8]) -> anyhow::Result<()> {
        let mut writer = self.writer.lock();
        writer.write_all(data)?;
        writer.flush()?;
        Ok(())
    }

    /// User/CLI input: stamps `last_input` so the output that immediately
    /// follows (echo, prompt repaint) is not mistaken for work output.
    pub fn write_input(&self, data: &[u8]) -> anyhow::Result<()> {
        *self.last_input.lock() = std::time::Instant::now();
        self.write(data)
    }

    pub fn resize(&self, cols: u16, rows: u16) -> anyhow::Result<()> {
        self.master.lock().resize(PtySize {
            rows: rows.max(2),
            cols: cols.max(2),
            pixel_width: 0,
            pixel_height: 0,
        })?;
        self.term.resize(cols, rows);
        Ok(())
    }

    /// Register the live output sink, first replaying the raw tail so a
    /// late subscriber (e.g. app restart) sees the recent screen.
    pub fn set_sink(&self, sink: OutputSink) {
        // Lock order sink → tail, mirroring the reader thread.
        let mut sink_slot = self.sink.lock();
        {
            let tail = self.tail.lock();
            if !tail.is_empty() {
                sink(&tail);
            }
        }
        *sink_slot = Some(sink);
    }

    pub fn has_exited(&self) -> bool {
        self.exited.load(Ordering::SeqCst)
    }

    /// PID of the foreground process group leader (what runs in the pane now).
    ///
    /// Unix-only: `process_group_leader` (tcgetpgrp on the PTY master) has no
    /// Windows counterpart — ConPTY has no process groups — and portable-pty
    /// only defines the method under `#[cfg(unix)]`, so we return None there.
    ///
    /// Windows callers do not use this. They ask the pane's process tree
    /// instead (`win_proc`), which answers the same questions: `app_running`
    /// below, and `meta::compute`'s choice of which process to read cwd from.
    /// Keeping the Unix arm byte-for-byte identical means no behavior change
    /// on Linux/macOS.
    pub fn shell_pid(&self) -> Option<u32> {
        #[cfg(unix)]
        {
            self.master.lock().process_group_leader().map(|p| p as u32)
        }
        #[cfg(not(unix))]
        {
            None
        }
    }

    /// Has the pane's process written anything yet? Used as a readiness
    /// signal after a restore: a shell that has printed its prompt is ready to
    /// read a command, whereas one still running its rc files may swallow it.
    pub fn has_output(&self) -> bool {
        !self.tail.lock().is_empty()
    }

    /// Root PID of the shell process spawned at pane creation.
    pub fn child_pid(&self) -> Option<u32> {
        self.child_pid
    }

    /// Whether a foreground command/app (not just the shell) is running in the
    /// pane right now — the signal the status state machine uses to tell
    /// "running a command" from "sitting idle at the prompt".
    ///
    /// Unix: the foreground process group differs from the shell.
    /// Windows: ConPTY has no foreground process group, so we approximate with
    /// "the pane's shell has a live child process" — external commands (claude,
    /// node, npm, git, ...) run as children of `powershell.exe`. Pure in-process
    /// PowerShell cmdlet work (e.g. `Start-Sleep`, `1..9 | %{...}`) spawns no
    /// child and won't register, which is acceptable: amux runs external agents.
    pub fn app_running(&self) -> bool {
        #[cfg(unix)]
        {
            let fg = self.shell_pid();
            fg.is_some() && fg != self.child_pid()
        }
        #[cfg(windows)]
        {
            self.child_pid()
                .is_some_and(|shell| !crate::win_proc::tree().children_of(shell).is_empty())
        }
    }

    pub fn kill(&self) {
        let _ = self.killer.lock().kill();
    }

    /// Stand in for the frontend terminal, for tests that drive a real shell.
    ///
    /// ConPTY asks for the cursor position (`ESC[6n`) as the shell starts and
    /// will not pump its output until something answers; PSReadLine re-asks on
    /// every redraw. xterm.js does this in the real app, so headless tests
    /// must. Inert on Unix, where nothing asks.
    #[cfg(test)]
    pub(crate) fn answer_cursor_queries(self: &Arc<Self>) {
        let responder = Arc::clone(self);
        self.set_sink(Box::new(move |chunk| {
            const DSR: &[u8] = b"\x1b[6n";
            for w in chunk.windows(DSR.len()) {
                if w == DSR {
                    let _ = responder.write(b"\x1b[1;1R");
                }
            }
        }));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    /// Headless end-to-end: spawn a shell, run a command, read the screen.
    #[test]
    fn echo_round_trip() {
        let pane = Pane::spawn(
            PaneId::new(),
            WorkspaceId::new(),
            TabId::new(),
            80,
            24,
            None,
            None,
            || {},
            |_| {},
        )
        .expect("spawn pane");

        pane.answer_cursor_queries();

        pane.write(b"echo amux-$((40+2))\r").expect("write");

        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let screen = pane.term.read_screen();
            if screen.contains("amux-42") {
                break;
            }
            if Instant::now() >= deadline {
                let tail = pane.tail.lock();
                panic!(
                    "screen never showed 'amux-42'.\n--- read_screen() ({} chars) ---\n{screen}\n--- raw tail ({} bytes) ---\n{}\n--- end ---",
                    screen.len(),
                    tail.len(),
                    String::from_utf8_lossy(&tail),
                );
            }
            std::thread::sleep(Duration::from_millis(100));
        }

        pane.kill();
    }

    /// Sinks receive live output, and late subscribers get the tail replay.
    #[test]
    fn sink_receives_output_with_replay() {
        let pane = Pane::spawn(
            PaneId::new(),
            WorkspaceId::new(),
            TabId::new(),
            80,
            24,
            None,
            None,
            || {},
            |_| {},
        )
        .expect("spawn pane");
        pane.answer_cursor_queries();
        pane.write(b"echo replay-me\r").expect("write");

        // Wait until the shell has actually produced the output into the tail,
        // then attach a *late* collector that must receive it via tail replay.
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline {
            if String::from_utf8_lossy(pane.tail.lock().as_slice()).contains("replay-me") {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }

        let (tx, rx) = std::sync::mpsc::channel::<Vec<u8>>();
        pane.set_sink(Box::new(move |chunk| {
            let _ = tx.send(chunk.to_vec());
        }));

        let mut collected = Vec::new();
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            if let Ok(chunk) = rx.recv_timeout(Duration::from_millis(200)) {
                collected.extend_from_slice(&chunk);
                if String::from_utf8_lossy(&collected).contains("replay-me") {
                    break;
                }
            }
        }
        assert!(
            String::from_utf8_lossy(&collected).contains("replay-me"),
            "sink never saw replayed output"
        );

        pane.kill();
    }
}
