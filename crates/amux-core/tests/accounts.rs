//! Which Claude account a `claude` in a pane really gets.
//!
//! Its own test process, like `claude_resume.rs`: it points `HOME` and the
//! accounts folder at a scratch place, and both are global to a process. The
//! shells are real; `claude` is a script that writes down how it was started.
#![cfg(unix)]

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use amux_core::accounts::Store;
use amux_core::session::ResumePrefs;
use amux_core::Engine;
use amux_protocol::{PaneId, SplitAxis};

const SESSION: &str = "aaa130ca-cf95-441c-9812-a6587b6dfced";

/// How each `claude` was started so far: its config folder, its usage file and
/// its arguments. Waits for `count` of them.
fn calls(home: &Path, count: usize) -> Vec<Vec<String>> {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let text = std::fs::read_to_string(home.join("calls")).unwrap_or_default();
        let lines: Vec<Vec<String>> =
            text.lines().map(|l| l.split('|').map(str::to_owned).collect()).collect();
        if lines.len() >= count || Instant::now() >= deadline {
            assert_eq!(lines.len(), count, "calls so far: {lines:?}");
            return lines;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn account_of(engine: &Engine, pane: PaneId) -> Option<String> {
    engine.snapshot().panes.iter().find(|p| p.id == pane).unwrap().claude_account.clone()
}

/// A shell reading its startup files swallows what is typed at it.
fn wait_for_prompt(engine: &Engine, pane: PaneId) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while !engine.pane(pane).unwrap().has_output() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(20));
    }
    std::thread::sleep(Duration::from_millis(200));
}

fn setup() -> PathBuf {
    let home = std::env::temp_dir().join(format!("amux-accounts-it-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&home);
    std::fs::create_dir_all(home.join("bin")).unwrap();
    std::fs::create_dir_all(home.join(".claude/projects/-work")).unwrap();
    std::fs::write(home.join(format!(".claude/projects/-work/{SESSION}.jsonl")), "{}\n").unwrap();
    std::fs::write(home.join(".profile"), "PATH=\"$HOME/bin:$PATH\"\n").unwrap();
    let claude = home.join("bin/claude");
    std::fs::write(
        &claude,
        "#!/bin/sh\nprintf '%s|%s|%s\\n' \"$CLAUDE_CONFIG_DIR\" \"$AMUX_USAGE_FILE\" \"$*\" >> \"$HOME/calls\"\n",
    )
    .unwrap();
    std::fs::set_permissions(&claude, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    std::env::set_var("HOME", &home);
    std::env::set_var("SHELL", "/bin/sh");
    std::env::set_var("AMUX_ACCOUNTS_DIR", home.join("accounts"));
    std::env::remove_var("CLAUDE_CONFIG_DIR");
    std::env::remove_var("AMUX_USAGE_FILE");
    home
}

#[test]
fn a_panes_claude_runs_on_the_panes_account() {
    let home = setup();
    let store = Store::open().unwrap();
    let id = store.add("회사").unwrap().id;
    let folder = home.join("accounts").join(&id).to_string_lossy().into_owned();
    let on_account = |call: &[String], args: &str| {
        assert_eq!(call[0], folder);
        assert_eq!(call[1], format!("{folder}/amux-usage.json"));
        assert!(call[2].starts_with(args), "{call:?}");
        assert!(call[2].contains("--settings {\"autoMemoryDirectory\":"), "{call:?}");
    };

    // A workspace opens on the default account; a tab and a split take after
    // the pane they were opened from.
    let engine = Engine::new();
    engine.set_default_account(Some(id.clone()));
    let (ws, _, pane) = engine.create_workspace(None, None, None, 80, 24).unwrap();
    wait_for_prompt(&engine, pane);
    engine.type_claude(pane, "claude --resume one").unwrap();
    on_account(&calls(&home, 1)[0], "--resume one");
    let split = engine.split_pane(pane, SplitAxis::Horizontal, 80, 24).unwrap();
    let (_, tab_pane) = engine.new_tab(ws, None, 80, 24).unwrap();
    assert_eq!(account_of(&engine, split), Some(id.clone()));
    assert_eq!(account_of(&engine, tab_pane), Some(id.clone()));

    // Back to the person's own login: the shell itself changes over, so a
    // `claude` typed there by hand later is on it as well.
    engine.set_pane_account(pane, None).unwrap();
    engine.type_claude(pane, "claude --resume two").unwrap();
    assert_eq!(calls(&home, 2)[1], ["", "", "--resume two"]);
    engine.write_pane(pane, b"claude by hand\r").unwrap();
    assert_eq!(calls(&home, 3)[2], ["", "", "by hand"]);
    assert_eq!(account_of(&engine, split), Some(id.clone()), "only this pane was switched");

    // And over to the account again, this time without starting anything. What
    // the person had begun to type at the prompt must not run along with it.
    engine.write_pane(pane, b"claude half a line; claude ").unwrap();
    std::thread::sleep(Duration::from_millis(200));
    engine.set_pane_account(pane, Some(id.clone())).unwrap();
    engine.type_claude(pane, "").unwrap();
    engine.write_pane(pane, b"claude by hand\r").unwrap();
    assert_eq!(calls(&home, 4)[3][0], folder);
    assert!(engine.set_pane_account(pane, Some("nope".into())).is_err());
    assert_eq!(account_of(&engine, pane), Some(id.clone()));

    // A restore brings the conversation back on the account it was on.
    for other in [split, tab_pane] {
        engine.close_pane(other).unwrap();
    }
    engine.set_claude_session(pane, Some(SESSION.into())).unwrap();
    let saved = engine.session_snapshot();
    engine.shutdown();
    let restore = |engine: &Arc<Engine>| {
        engine.restore_session(&saved, 80, 24, &ResumePrefs::default()).unwrap();
        engine.snapshot().panes[0].claude_account.clone()
    };
    let engine = Engine::new();
    assert_eq!(restore(&engine), Some(id.clone()));
    on_account(&calls(&home, 5)[4], &format!("--resume {SESSION}"));
    engine.shutdown();

    // The same with a list of accounts that will not open this once.
    let list = home.join("accounts/accounts.json");
    let good = std::fs::read(&list).unwrap();
    std::fs::write(&list, "{ not json").unwrap();
    let engine = Engine::new();
    assert_eq!(restore(&engine), Some(id.clone()), "the next save would forget the account");
    on_account(&calls(&home, 6)[5], &format!("--resume {SESSION}"));
    engine.shutdown();
    std::fs::write(&list, good).unwrap();

    // A shell amux cannot bring to another account: the command it types is on
    // the right one all the same.
    let engine = Engine::new();
    let (_, _, pane) = engine.create_workspace(None, None, None, 80, 24).unwrap();
    wait_for_prompt(&engine, pane);
    std::env::set_var("SHELL", "/bin/tcsh");
    engine.set_pane_account(pane, Some(id.clone())).unwrap();
    engine.type_claude(pane, "").unwrap();
    for (i, name) in ["three", "four"].into_iter().enumerate() {
        engine.type_claude(pane, &format!("claude --resume {name}")).unwrap();
        on_account(&calls(&home, 7 + i)[6 + i], &format!("--resume {name}"));
    }
    std::env::set_var("SHELL", "/bin/sh");
    engine.shutdown();

    // Unless the account is gone: the pane still opens, on the person's login.
    store.remove(&id).unwrap();
    let engine = Engine::new();
    assert_eq!(restore(&engine), None);
    assert_eq!(calls(&home, 9)[8], ["", "", &format!("--resume {SESSION}")]);
    engine.shutdown();
    let _ = std::fs::remove_dir_all(home);
}
