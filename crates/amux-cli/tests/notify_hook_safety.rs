//! `amux notify` runs as a Claude Code hook in every session, so it must
//! never hurt the session that runs it nor touch a pane that isn't its own:
//!
//! - bad arguments exit 0 (exit 2 would read as "block" on Stop and on
//!   UserPromptSubmit, so a version skew could keep Claude from stopping),
//! - with no `AMUX_PANE_ID` (a Claude session in some other terminal that
//!   shares the global hooks) it does nothing instead of flipping the pane
//!   that happens to be on screen,
//! - a StopFailure payload, which has no `message`, still yields a readable
//!   notification body from its `error` fields.

use std::io::Write;
use std::process::{Command, Stdio};
use std::time::Duration;

use amux_protocol::PaneStatus;

fn amux(args: &[&str], pane: Option<String>, stdin: Option<String>) -> std::process::ExitStatus {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_amux"));
    cmd.args(args).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null());
    match pane {
        Some(p) => cmd.env(amux_protocol::env_keys::PANE_ID, p),
        None => cmd.env_remove(amux_protocol::env_keys::PANE_ID),
    };
    let mut child = cmd.spawn().expect("run amux");
    if let Some(s) = stdin {
        child.stdin.take().unwrap().write_all(s.as_bytes()).unwrap();
    } else {
        drop(child.stdin.take());
    }
    child.wait().unwrap()
}

#[tokio::test]
async fn notify_is_safe_as_a_hook() {
    let socket = std::env::temp_dir()
        .join(format!("amux-notifysafety-{}.sock", std::process::id()))
        .to_string_lossy()
        .into_owned();
    std::env::set_var(amux_protocol::env_keys::SOCKET, &socket);

    let engine = amux_core::Engine::new();
    tokio::spawn(amux_core::server::run(std::sync::Arc::clone(&engine)));
    // `hidden` is in a background workspace (notifications for it are recorded);
    // `pane` is the one on screen (the fallback target of a pane-less notify).
    let (_ws0, _tab0, hidden) = engine
        .create_workspace(Some("뒤".into()), Some("숨김".into()), None, 80, 24)
        .unwrap();
    let (_ws, _tab, pane) = engine
        .create_workspace(Some("훅".into()), Some("안전".into()), None, 80, 24)
        .unwrap();
    let p = pane.to_string();
    let status_of = |id: amux_protocol::PaneId| {
        engine.snapshot().panes.iter().find(|x| x.id == id).map(|x| x.status).unwrap()
    };

    // Bad arguments never fail the hook.
    let st = tokio::task::spawn_blocking(|| amux(&["notify", "--kind", "bogus"], None, None)).await.unwrap();
    assert!(st.success(), "bad notify arguments must exit 0, got {st:?}");
    let st = tokio::task::spawn_blocking(|| amux(&["notify", "--no-such-flag"], None, None)).await.unwrap();
    assert!(st.success(), "unknown notify flags must exit 0, got {st:?}");

    // Wait until the server answers (a real notify from inside the pane).
    let mut ready = false;
    for _ in 0..50 {
        let p2 = p.clone();
        let st = tokio::task::spawn_blocking(move || amux(&["notify", "--kind", "progress"], Some(p2), None))
            .await
            .unwrap();
        if st.success() && status_of(pane) == PaneStatus::Processing {
            ready = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(ready, "server never accepted a notify from the pane");

    // No pane id: must not touch the (only, therefore visible) pane.
    let st = tokio::task::spawn_blocking(|| amux(&["notify", "--kind", "done"], None, None)).await.unwrap();
    assert!(st.success());
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(
        status_of(pane),
        PaneStatus::Processing,
        "a notify without AMUX_PANE_ID changed a pane it does not belong to",
    );
    assert_eq!(status_of(hidden), PaneStatus::Idle);

    // StopFailure: body comes from `error` / `error_details`.
    let payload = r#"{"session_id":"s","hook_event_name":"StopFailure","error":"rate_limit","error_details":"Usage limit reached"}"#;
    let h = hidden.to_string();
    let st = tokio::task::spawn_blocking(move || {
        amux(&["notify", "--kind", "attention", "--title", "Claude API 오류", "--from-claude-hook"], Some(h), Some(payload.into()))
    })
    .await
    .unwrap();
    assert!(st.success());
    let snap = engine.snapshot();
    let info = snap.panes.iter().find(|x| x.id == hidden).unwrap();
    assert_eq!(info.status, PaneStatus::Waiting);
    let body = info.notification.as_ref().and_then(|n| n.body.clone()).unwrap_or_default();
    assert!(body.contains("rate_limit"), "StopFailure body should name the error, got {body:?}");

    engine.shutdown();
    let _ = std::fs::remove_file(&socket);
}
