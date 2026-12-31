//! Scheduled runs ("예약"): what the page cannot do by itself.
//!
//! The page runs the schedules (src/lib/schedules.svelte.ts): it has the clock,
//! starts the chat and knows when it is over and how that went. This side keeps
//! the file, runs the command that comes first, and tells the person of the end.

use std::fs::{self, File, OpenOptions, TryLockError};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, RecvTimeoutError, SyncSender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use amux_core::Engine;
use amux_protocol::{NotifyKind, PaneId};
use serde::Serialize;
use serde_json::Value;
use tauri::State;

use crate::chat::{no_window, SESSION_IDENTITY_ENV};
use crate::commands::existing_folder;

/// Another place for the schedules file, for a second amux (a dev build, a
/// test) that is not to run the person's schedules.
const ENV_SCHEDULES_FILE: &str = "AMUX_SCHEDULES_FILE";

/// A command that takes longer is stuck.
const WITHIN: Duration = Duration::from_secs(5 * 60);
/// More output than this is nothing to compare, nor to show Claude.
const MOST: usize = 1024 * 1024;
/// Goes before the output of the command itself. What a login shell prints when
/// it starts (`Agent pid 4711`) may be new each time.
const BEGIN: &str = "[amux: the command begins]";

/// The lock on the schedules file, for as long as this amux runs them.
#[derive(Default)]
pub struct Holder(Mutex<Option<File>>);

#[derive(Serialize)]
pub struct Loaded {
    /// This amux runs the schedules. False: another one does already.
    owner: bool,
    /// The file as the page last saved it; null when there is none.
    data: Option<Value>,
    /// What to tell the person about the file, "" when it is fine.
    note: String,
}

#[derive(Serialize)]
pub struct Printed {
    ok: bool,
    /// Everything the command printed on stdout.
    out: String,
    /// Why it counts as failed, "" when it does not.
    why: String,
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn schedules_file() -> PathBuf {
    std::env::var_os(ENV_SCHEDULES_FILE)
        .map(PathBuf::from)
        .unwrap_or_else(|| amux_protocol::config_dir().join("amux").join("schedules.json"))
}

/// To write a file that only the person can read: it has what commands printed.
fn private() -> OpenOptions {
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options
}

impl Holder {
    fn held(&self) -> MutexGuard<'_, Option<File>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Whether this amux runs the schedules in `file`. The system drops the
    /// lock when the amux that has it ends, however it ends; until then a page
    /// that asks again (it was reloaded) still has it.
    fn take(&self, file: &Path) -> io::Result<bool> {
        let mut held = self.held();
        if held.is_none() {
            let lock = private().open(file.with_extension("json.lock"))?;
            match lock.try_lock() {
                Ok(()) => *held = Some(lock),
                Err(TryLockError::WouldBlock) => return Ok(false),
                Err(TryLockError::Error(e)) => return Err(e),
            }
        }
        Ok(true)
    }
}

fn load(holder: &Holder, file: &Path) -> io::Result<Loaded> {
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir)?;
    }
    let owner = holder.take(file)?;
    let bytes = match fs::read(file) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            return Ok(Loaded { owner, data: None, note: String::new() });
        }
        // Not the same as "no schedules": the next save would wipe them out.
        Err(e) => return Err(e),
    };
    let (data, note) = match serde_json::from_slice(&bytes) {
        Ok(data) => (Some(data), String::new()),
        Err(_) if !owner => (None, "예약 파일을 읽을 수 없습니다".into()),
        // Kept for the person to look at, like session.rs does.
        Err(_) => {
            let aside = file.with_extension("json.bad");
            fs::rename(file, &aside)?;
            let kept = format!("원래 파일은 여기에 남겨 두었습니다: {}", aside.display());
            (None, format!("예약 파일을 읽을 수 없어 빈 목록으로 시작했습니다. {kept}"))
        }
    };
    Ok(Loaded { owner, data, note })
}

fn save(holder: &Holder, file: &Path, data: &Value) -> io::Result<()> {
    let held = holder.held();
    if held.is_none() {
        return Err(io::Error::other("다른 amux가 예약을 실행하고 있습니다"));
    }
    let tmp = file.with_extension("json.tmp");
    let mut out = private().open(&tmp)?;
    out.write_all(&serde_json::to_vec_pretty(data)?)?;
    out.sync_all()?;
    fs::rename(&tmp, file)
}

#[cfg(unix)]
fn shell(command: &str) -> Command {
    let mut cmd = Command::new(std::env::var_os("SHELL").unwrap_or_else(|| "/bin/bash".into()));
    cmd.args(["-l", "-c", command]);
    // A group of its own, to end what it started along with it (`end`).
    std::os::unix::process::CommandExt::process_group(&mut cmd, 0);
    cmd
}

#[cfg(windows)]
fn shell(command: &str) -> Command {
    let mut cmd = Command::new(std::env::var_os("AMUX_SHELL").unwrap_or_else(|| "powershell.exe".into()));
    cmd.args(["-Command", command]);
    cmd
}

/// End the command and all it started.
fn end(child: &mut Child) {
    #[cfg(unix)]
    {
        let group = format!("-{}", child.id());
        let tell = |signal| {
            let mut kill = Command::new("kill");
            kill.args([signal, "--", &group]).stderr(Stdio::null()).status().is_ok_and(|s| s.success())
        };
        tell("-TERM");
        let patience = Instant::now() + Duration::from_secs(2);
        while tell("-0") && Instant::now() < patience {
            // Until it is waited for, the ended shell still counts as there.
            let _ = child.try_wait();
            std::thread::sleep(Duration::from_millis(50));
        }
        tell("-KILL");
    }
    #[cfg(windows)]
    crate::chat::signal(child.id(), true);
    let _ = child.kill();
    let _ = child.wait();
}

/// Hand on what `from` prints, `errors` with it. Goes on reading when nobody
/// takes it any more: a program left running would fail at its next line.
fn pour(mut from: impl Read + Send + 'static, errors: bool, to: SyncSender<(bool, Vec<u8>)>) {
    std::thread::spawn(move || {
        let mut buf = [0; 8192];
        while let Ok(n @ 1..) = from.read(&mut buf) {
            let _ = to.send((errors, buf[..n].to_vec()));
        }
    });
}

/// Run `command` like the person's terminal would (a login shell has the PATH
/// that a desktop launcher leaves out): all it printed, or why it failed.
fn run(command: &str, folder: &Path, within: Duration) -> Result<String, String> {
    const TICK: Duration = Duration::from_millis(20);
    // On one line: the shell counts them when it complains.
    let begin = format!("echo '{BEGIN}'; ");
    let mut cmd = shell(&format!("{begin}{command}"));
    no_window(&mut cmd).current_dir(folder);
    for key in SESSION_IDENTITY_ENV {
        cmd.env_remove(key);
    }
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("셸을 실행하지 못함: {e}"))?;

    let (to, printed) = mpsc::sync_channel(16);
    pour(child.stdout.take().ok_or("stdout 없음")?, false, to.clone());
    pour(child.stderr.take().ok_or("stderr 없음")?, true, to);
    let (mut out, mut errors) = (Vec::new(), Vec::new());
    let started = Instant::now();
    let mut gone: Option<Instant> = None;
    let wrong = loop {
        match printed.recv_timeout(TICK) {
            Ok((false, bytes)) => out.extend(bytes),
            Ok((true, bytes)) => {
                errors.extend(bytes);
                errors.drain(..errors.len().saturating_sub(4096)); // only its last line is told
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) if gone.is_some() => break None,
            Err(RecvTimeoutError::Disconnected) => std::thread::sleep(TICK),
        }
        if gone.is_none() && child.try_wait().map_err(err)?.is_some() {
            gone = Some(Instant::now());
        }
        if out.len() > MOST {
            break Some("출력이 1MB를 넘음");
        }
        match gone {
            None if started.elapsed() > within => break Some("5분 안에 끝나지 않음"),
            // What is still to come is on its way, but a program left running
            // (`server & echo ok`) keeps the output open for good.
            Some(at) if at.elapsed() > Duration::from_secs(1) => break None,
            _ => {}
        }
    };
    drop(printed);
    if let Some(why) = wrong {
        end(&mut child);
        return Err(why.into());
    }
    let status = child.wait().map_err(err)?;
    let out = String::from_utf8_lossy(&out);
    let out = out.split_once(BEGIN).map_or(&*out, |(_, own)| own.trim_start_matches('\r').strip_prefix('\n').unwrap_or(own));
    if status.success() {
        return Ok(out.into());
    }
    // (It quotes the line it does not understand.)
    let errors = String::from_utf8_lossy(&errors).replace(&begin, "");
    Err(match (errors.lines().rev().map(str::trim).find(|l| !l.is_empty()), status.code()) {
        (Some(line), _) => line.chars().take(200).collect(),
        // Like a `grep` that found nothing.
        (None, Some(code)) if out.is_empty() => format!("아무 출력 없이 실패함(종료 코드 {code})"),
        (None, Some(code)) => format!("종료 코드 {code}"),
        (None, None) => status.to_string(), // a signal
    })
}

/// Read the saved schedules and, unless another amux holds them, take them on.
#[tauri::command]
pub async fn schedules_load(holder: State<'_, Holder>) -> Result<Loaded, String> {
    load(&holder, &schedules_file()).map_err(err)
}

/// Replace the file in one step. Only the amux that holds it may.
#[tauri::command]
pub async fn schedules_save(holder: State<'_, Holder>, data: Value) -> Result<(), String> {
    save(&holder, &schedules_file(), &data).map_err(err)
}

/// Run the command of a schedule in `folder` and hand over what it printed.
#[tauri::command]
pub async fn schedule_command(command: String, folder: String) -> Result<Printed, String> {
    let folder = existing_folder(&folder)?;
    let ran = tauri::async_runtime::spawn_blocking(move || run(&command, &folder, WITHIN)).await.map_err(err)?;
    Ok(match ran {
        Ok(out) => Printed { ok: true, out, why: String::new() },
        Err(why) => Printed { ok: false, out: String::new(), why },
    })
}

/// A run is over: say so on its tab, or that it went wrong before it had one.
#[tauri::command]
pub fn schedule_alert(
    engine: State<'_, Arc<Engine>>,
    pane: Option<PaneId>,
    kind: Option<NotifyKind>,
    title: String,
    body: String,
) {
    match pane {
        Some(pane) => engine.run_ended(pane, kind, body),
        None => amux_core::notify::send_desktop(NotifyKind::Attention, &title, &body),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("amux-schedule-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn one_amux_runs_them_and_the_others_look() {
        let dir = temp_dir("hold");
        let file = dir.join("amux/schedules.json"); // the folder is not there yet
        let (first, second) = (Holder::default(), Holder::default());
        let got = load(&first, &file).unwrap();
        assert!(got.owner && got.data.is_none() && got.note.is_empty());
        let data = json!({ "version": 1, "jobs": [{ "name": "아침 변경 요약" }], "runs": [] });
        save(&first, &file, &data).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        }

        let got = load(&second, &file).unwrap();
        assert!(!got.owner);
        assert_eq!(got.data.as_ref(), Some(&data), "it still shows them");
        assert!(save(&second, &file, &json!({})).is_err());
        let got = load(&first, &file).unwrap();
        assert!(got.owner, "a page that was reloaded goes on running them");
        assert_eq!(got.data.as_ref(), Some(&data));

        drop(first); // that amux ends
        // A shell that another test is just starting has the lock too, until it
        // is on its own.
        let patience = Instant::now() + Duration::from_secs(2);
        while !second.take(&file).unwrap() && Instant::now() < patience {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(load(&second, &file).unwrap().owner);
        save(&second, &file, &json!({ "version": 1 })).unwrap();
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_file_that_cannot_be_read_is_never_taken_for_an_empty_one() {
        let dir = temp_dir("bad");
        let file = dir.join("schedules.json");
        let (first, second) = (Holder::default(), Holder::default());
        fs::write(&file, r#"{"version":1,"jobs":[{"na"#).unwrap();
        assert!(first.take(&file).unwrap());
        assert!(!load(&second, &file).unwrap().note.is_empty());
        assert!(file.exists(), "moving it is for the amux that runs them");
        let got = load(&first, &file).unwrap();
        assert!(got.owner && got.data.is_none());
        assert!(got.note.starts_with("예약 파일을 읽을 수 없어 빈 목록으로") && got.note.ends_with("schedules.json.bad"), "{}", got.note);
        assert_eq!(fs::read_to_string(dir.join("schedules.json.bad")).unwrap(), r#"{"version":1,"jobs":[{"na"#);
        assert!(!file.exists());

        fs::create_dir(&file).unwrap(); // there, and not readable
        assert!(load(&first, &file).is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_command_hands_over_what_it_printed_or_why_it_failed() {
        let dir = temp_dir("command");
        let run = |command: &str| run(command, &dir, WITHIN);
        assert_eq!(run("echo 하나; echo two >&2; printf 'three\\n\\n'").unwrap(), "하나\nthree\n\n");
        assert_eq!(run("pwd -P").unwrap().trim_end(), dir.canonicalize().unwrap().to_str().unwrap());
        assert_eq!(run("cat").unwrap(), "", "there is nothing to read, it does not wait for it");
        assert_eq!(run("echo 하나 | grep 둘").unwrap_err(), "아무 출력 없이 실패함(종료 코드 1)");
        assert_eq!(run("echo 하나; exit 3").unwrap_err(), "종료 코드 3");
        assert_eq!(run("echo ok; echo 'fatal: 원격을 읽지 못함' >&2; echo >&2; exit 1").unwrap_err(), "fatal: 원격을 읽지 못함");
        assert!(!run("no-such-program").unwrap_err().contains('2'), "it is on their line 1");
        assert!(!run("if; then").unwrap_err().contains("amux"), "nor is there anything else on it");
        assert_eq!(run("printf 'x%.0s' $(seq 5000) >&2; exit 1").unwrap_err().len(), 200);
        assert_eq!(run("head -c 1048000 /dev/zero | tr '\\0' x").unwrap().len(), 1_048_000, "just not too much");
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_command_cannot_hold_a_run_up_for_good() {
        let dir = temp_dir("stuck");
        let started = Instant::now();
        assert_eq!(run("yes", &dir, WITHIN).unwrap_err(), "출력이 1MB를 넘음");
        assert!(started.elapsed() < Duration::from_secs(5));

        // What it left running is no reason to wait, nor ended for it.
        let started = Instant::now();
        assert_eq!(run("sleep 5 & echo $! > left; echo hi", &dir, WITHIN).unwrap(), "hi\n");
        assert!(started.elapsed() < Duration::from_secs(4));
        let alive = |file: &str| {
            let pid = fs::read_to_string(dir.join(file)).unwrap();
            Command::new("kill").args(["-0", pid.trim()]).stderr(Stdio::null()).status().unwrap().success()
        };
        assert!(alive("left"));

        // Out of time, everything it started goes too, wanting to or not.
        let stubborn = "trap '' TERM; sleep 300 & echo $! > stuck; wait";
        assert_eq!(run(stubborn, &dir, Duration::from_millis(1500)).unwrap_err(), "5분 안에 끝나지 않음");
        let patience = Instant::now() + Duration::from_secs(3);
        while alive("stuck") && Instant::now() < patience {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(!alive("stuck"));
        fs::remove_dir_all(dir).unwrap();
    }
}
