//! Auto-compaction restarts the Claude Code session *inside* a turn and fires
//! `SessionStart` with `source: "compact"`. The SessionStart hook runs
//! `amux notify --kind idle --from-claude-hook`, which used to flip a busy
//! pane to idle mid-turn. The id must still be recorded (restore depends on
//! it), but the pane has to stay busy. A normal startup must still read idle.

use std::io::Write;
use std::process::{Command, Stdio};
use std::time::Duration;

use amux_protocol::{NotifyKind, PaneStatus};

const COMPACTED: &str = "bbb130ca-cf95-441c-9812-a6587b6dfced";
const STARTED: &str = "ccc130ca-cf95-441c-9812-a6587b6dfced";

fn run_hook(pane: String, payload: String) -> bool {
    for _ in 0..50 {
        let mut child = Command::new(env!("CARGO_BIN_EXE_amux"))
            .args(["notify", "--kind", "idle", "--from-claude-hook"])
            .env(amux_protocol::env_keys::PANE_ID, &pane)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("run the amux binary the hooks run");
        child.stdin.take().unwrap().write_all(payload.as_bytes()).unwrap();
        if child.wait().unwrap().success() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    false
}

#[tokio::test]
async fn compaction_records_the_session_but_keeps_the_turn_busy() {
    let socket = std::env::temp_dir()
        .join(format!("amux-compacttest-{}.sock", std::process::id()))
        .to_string_lossy()
        .into_owned();
    std::env::set_var(amux_protocol::env_keys::SOCKET, &socket);

    let engine = amux_core::Engine::new();
    tokio::spawn(amux_core::server::run(std::sync::Arc::clone(&engine)));
    let (_ws, _tab, pane) = engine
        .create_workspace(Some("작업".into()), Some("압축".into()), None, 80, 24)
        .unwrap();

    // A turn is in flight (UserPromptSubmit / PostToolUse report progress).
    engine.notify_pane(pane, NotifyKind::Progress, None, None);
    assert_eq!(engine.snapshot().panes[0].status, PaneStatus::Processing);

    // Auto-compaction mid-turn.
    let payload = format!(
        r#"{{"session_id":"{COMPACTED}","hook_event_name":"SessionStart","source":"compact"}}"#
    );
    let p = pane.to_string();
    assert!(tokio::task::spawn_blocking(move || run_hook(p, payload)).await.unwrap());

    let snap = engine.snapshot();
    assert_eq!(snap.panes[0].claude_session.as_deref(), Some(COMPACTED), "restore id must still be recorded");
    assert_eq!(snap.panes[0].status, PaneStatus::Processing, "compaction must not end the turn");

    // A real (re)start still reports idle.
    let payload = format!(
        r#"{{"session_id":"{STARTED}","hook_event_name":"SessionStart","source":"startup"}}"#
    );
    let p = pane.to_string();
    assert!(tokio::task::spawn_blocking(move || run_hook(p, payload)).await.unwrap());

    let snap = engine.snapshot();
    assert_eq!(snap.panes[0].claude_session.as_deref(), Some(STARTED));
    assert_eq!(snap.panes[0].status, PaneStatus::Idle);

    engine.shutdown();
    let _ = std::fs::remove_file(&socket);
}
