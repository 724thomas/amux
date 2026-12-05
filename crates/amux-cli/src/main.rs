//! `amux` — control a running amux app over its local socket
//! (Unix domain socket on Unix, named pipe on Windows).
//!
//! Inside a pane, `$AMUX_PANE_ID` / `$AMUX_SOCKET` are preset, so commands
//! like `amux read-screen` or `amux notify` need no arguments — which is
//! exactly what agent hooks want.

use std::io::{BufRead, BufReader, Read, Write};

use anyhow::{bail, Context};
use clap::{Parser, Subcommand};
use interprocess::local_socket::{prelude::*, Name, Stream};
use serde_json::{json, Value};

#[derive(Parser)]
#[command(
    name = "amux",
    version,
    about = "Control a running amux app (panes, workspaces, notifications) over its local socket"
)]
struct Cli {
    /// Socket name/path (defaults to $AMUX_SOCKET, then the per-user default)
    #[arg(long, global = true)]
    socket: Option<String>,

    /// Print raw JSON responses instead of human-readable tables
    #[arg(long, global = true)]
    json: bool,

    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// List workspaces, tabs and panes
    Ls,
    /// Workspace operations
    #[command(subcommand)]
    Ws(WsCommand),
    /// Tab operations (a tab is one named screen inside a workspace)
    #[command(subcommand)]
    Tab(TabCommand),
    /// Split a pane *within its tab* (defaults to the calling pane via $AMUX_PANE_ID)
    Split {
        pane: Option<String>,
        /// Split side-by-side (default)
        #[arg(long, conflicts_with = "down")]
        right: bool,
        /// Split stacked
        #[arg(long)]
        down: bool,
    },
    /// Send literal text to a pane
    Send {
        text: String,
        /// Target pane (defaults to $AMUX_PANE_ID)
        #[arg(long)]
        pane: Option<String>,
        /// Append Enter after the text
        #[arg(long)]
        enter: bool,
    },
    /// Send named keys to a pane (Enter, C-c, Up, ...)
    SendKeys {
        keys: Vec<String>,
        /// Target pane (defaults to $AMUX_PANE_ID)
        #[arg(long)]
        pane: Option<String>,
    },
    /// Read a pane's current screen contents
    ReadScreen { pane: Option<String> },
    /// Focus a pane
    Focus { pane: String },
    /// Raise a notification for a pane (for agent hooks)
    Notify {
        /// `idle` is what the SessionStart hook sends: it puts the pane in
        /// hook-managed mode with no work in flight. It was missing from this
        /// list while `scripts/install-claude-hooks.py` had been installing
        /// `amux notify --kind idle` all along, so that hook failed on every
        /// Claude start — silently, because hook commands end in `|| true`.
        #[arg(
            long,
            value_parser = ["attention", "done", "progress", "idle"],
            default_value = "attention"
        )]
        kind: String,
        #[arg(long)]
        title: Option<String>,
        #[arg(long)]
        body: Option<String>,
        /// Read a Claude Code hook JSON payload from stdin and extract the message
        #[arg(long)]
        from_claude_hook: bool,
    },
}

#[derive(Subcommand)]
enum WsCommand {
    /// Create a workspace
    Create {
        #[arg(long)]
        name: Option<String>,
        /// Name for the workspace's first tab (defaults to `탭 1`)
        #[arg(long)]
        tab_name: Option<String>,
        #[arg(long)]
        cwd: Option<std::path::PathBuf>,
    },
    /// Focus a workspace
    Focus { workspace: String },
}

#[derive(Subcommand)]
enum TabCommand {
    /// Open a tab (defaults to the active workspace)
    New {
        #[arg(long)]
        workspace: Option<String>,
        #[arg(long)]
        name: Option<String>,
    },
    /// Close a tab and every pane in it
    Close { tab: String },
    /// Bring a tab on screen
    Focus { tab: String },
    /// Rename a tab — the name every pane inside it is shown under
    Rename { tab: String, name: String },
}

struct Client {
    stream: Stream,
    next_id: u64,
}

/// Map our canonical socket string to the platform's `interprocess` name:
/// a filesystem path on Unix, a namespaced pipe name on Windows.
fn local_name(s: &str) -> std::io::Result<Name<'_>> {
    #[cfg(windows)]
    {
        use interprocess::local_socket::{GenericNamespaced, ToNsName};
        s.to_ns_name::<GenericNamespaced>()
    }
    #[cfg(not(windows))]
    {
        use interprocess::local_socket::{GenericFilePath, ToFsName};
        s.to_fs_name::<GenericFilePath>()
    }
}

impl Client {
    fn connect(name: &str) -> anyhow::Result<Self> {
        let stream = Stream::connect(local_name(name)?).with_context(|| {
            format!("amux 앱에 연결할 수 없습니다 ({name}). 앱이 실행 중인지 확인하세요.")
        })?;
        Ok(Self { stream, next_id: 1 })
    }

    fn call(&mut self, method: &str, params: Value) -> anyhow::Result<Value> {
        let request = json!({
            "jsonrpc": "2.0",
            "id": self.next_id,
            "method": method,
            "params": params,
        });
        self.next_id += 1;
        let mut line = serde_json::to_vec(&request)?;
        line.push(b'\n');
        self.stream.write_all(&line)?;

        let mut response_line = String::new();
        BufReader::new(&self.stream).read_line(&mut response_line)?;
        let response: Value = serde_json::from_str(&response_line)
            .context("invalid response from amux app")?;
        if let Some(error) = response.get("error").filter(|e| !e.is_null()) {
            bail!(
                "{} (code {})",
                error["message"].as_str().unwrap_or("unknown error"),
                error["code"]
            );
        }
        Ok(response.get("result").cloned().unwrap_or(Value::Null))
    }
}

fn short(uuid: &str, prefix: &str) -> String {
    format!("{}-{}", prefix, uuid.replace('-', "").chars().take(6).collect::<String>())
}

fn pane_or_env(pane: Option<String>) -> anyhow::Result<String> {
    pane.or_else(|| std::env::var("AMUX_PANE_ID").ok())
        .context("pane 인자를 주거나 amux pane 안에서 실행하세요 ($AMUX_PANE_ID)")
}

fn main() -> anyhow::Result<()> {
    let cli = match Cli::try_parse() {
        Ok(cli) => cli,
        // `notify` is what Claude Code hooks run, and Claude Code reads exit code
        // 2 from a Stop or UserPromptSubmit hook as "block": a typo or a version
        // skew between the hook command and this binary would keep Claude from
        // finishing, or swallow the user's prompt. Bad `notify` arguments are
        // therefore ignored, like every other `notify` failure.
        Err(e)
            if std::env::args().skip(1).any(|a| a == "notify")
                && !matches!(
                    e.kind(),
                    clap::error::ErrorKind::DisplayHelp | clap::error::ErrorKind::DisplayVersion
                ) =>
        {
            return Ok(())
        }
        Err(e) => e.exit(),
    };
    // A `notify` from outside any amux pane (a Claude session in another
    // terminal that shares the global hooks) has no pane of its own. The server
    // would fall back to the pane on screen and flip *its* status, so do nothing.
    if matches!(cli.command, Command::Notify { .. }) && std::env::var_os("AMUX_PANE_ID").is_none() {
        return Ok(());
    }
    let socket = cli.socket.unwrap_or_else(amux_protocol::default_socket_name);

    // `amux notify` is a fire-and-forget agent hook: outside an amux pane (or
    // when the app isn't running) it must do nothing and exit 0 so it never
    // breaks the calling session. This keeps the hook commands identical on
    // every OS and shell — no `2>/dev/null || true` wrapping needed.
    let lenient = matches!(cli.command, Command::Notify { .. });
    let mut client = match Client::connect(&socket) {
        Ok(client) => client,
        Err(_) if lenient => return Ok(()),
        Err(e) => return Err(e),
    };

    let result = match cli.command {
        Command::Ls => {
            let workspaces = client.call("workspace.list", Value::Null)?;
            let panes = client.call("pane.list", Value::Null)?;
            if cli.json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&json!({
                        "workspaces": workspaces,
                        "panes": panes,
                    }))?
                );
                return Ok(());
            }
            // Three levels now: workspace → tab (the named unit) → pane.
            for ws in workspaces.as_array().unwrap_or(&Vec::new()) {
                let ws_id = ws["id"].as_str().unwrap_or_default();
                println!("{}  {}", short(ws_id, "w"), ws["name"].as_str().unwrap_or(""));
                for tab in ws["tabs"].as_array().unwrap_or(&Vec::new()) {
                    let tab_id = tab["id"].as_str().unwrap_or_default();
                    let on_screen = if tab["id"] == ws["active_tab"] { "*" } else { " " };
                    println!(
                        "  {on_screen} {}  {}",
                        short(tab_id, "t"),
                        tab["name"].as_str().unwrap_or(""),
                    );
                    for pane in panes.as_array().unwrap_or(&Vec::new()) {
                        if pane["tab"] != tab["id"] {
                            continue;
                        }
                        let pane_id = pane["id"].as_str().unwrap_or_default();
                        let focused = if pane["id"] == tab["active_pane"] { "*" } else { " " };
                        let meta = &pane["meta"];
                        let branch = meta["git_branch"]
                            .as_str()
                            .map(|b| format!("⎇ {b} "))
                            .unwrap_or_default();
                        let ports: Vec<String> = meta["listening_ports"]
                            .as_array()
                            .map(|a| {
                                a.iter()
                                    .filter_map(|p| p.as_u64())
                                    .map(|p| format!(":{p}"))
                                    .collect()
                            })
                            .unwrap_or_default();
                        println!(
                            "    {focused} {}  {}{}  {}",
                            short(pane_id, "p"),
                            branch,
                            meta["cwd"].as_str().unwrap_or(""),
                            ports.join(" "),
                        );
                    }
                }
            }
            return Ok(());
        }

        Command::Ws(WsCommand::Create { name, tab_name, cwd }) => client.call(
            "workspace.create",
            json!({
                "name": name,
                "tab_name": tab_name,
                "cwd": cwd.map(|p| p.to_string_lossy().into_owned()),
            }),
        )?,

        Command::Ws(WsCommand::Focus { workspace }) => {
            client.call("workspace.focus", json!({ "workspace": workspace }))?
        }

        Command::Tab(TabCommand::New { workspace, name }) => {
            client.call("tab.new", json!({ "workspace": workspace, "name": name }))?
        }

        Command::Tab(TabCommand::Close { tab }) => {
            client.call("tab.close", json!({ "tab": tab }))?
        }

        Command::Tab(TabCommand::Focus { tab }) => {
            client.call("tab.focus", json!({ "tab": tab }))?
        }

        Command::Tab(TabCommand::Rename { tab, name }) => {
            client.call("tab.rename", json!({ "tab": tab, "name": name }))?
        }

        Command::Split { pane, down, .. } => {
            let pane = pane_or_env(pane)?;
            let axis = if down { "vertical" } else { "horizontal" };
            client.call("pane.split", json!({ "pane": pane, "axis": axis }))?
        }

        Command::Send { text, pane, enter } => {
            let pane = pane_or_env(pane)?;
            let text = if enter { format!("{text}\r") } else { text };
            client.call("pane.send_text", json!({ "pane": pane, "text": text }))?
        }

        Command::SendKeys { keys, pane } => {
            let pane = pane_or_env(pane)?;
            client.call("pane.send_keys", json!({ "pane": pane, "keys": keys }))?
        }

        Command::ReadScreen { pane } => {
            let pane = pane_or_env(pane)?;
            let result = client.call("pane.read_screen", json!({ "pane": pane }))?;
            if cli.json {
                println!("{}", serde_json::to_string_pretty(&result)?);
            } else {
                print!("{}", result["text"].as_str().unwrap_or(""));
            }
            return Ok(());
        }

        Command::Focus { pane } => client.call("pane.focus", json!({ "pane": pane }))?,

        Command::Notify { kind, title, body, from_claude_hook } => {
            let pane = std::env::var("AMUX_PANE_ID").ok();
            let (title, body) = if from_claude_hook {
                // Claude Code hooks pipe a JSON payload to stdin; pull the
                // human-readable message out without requiring jq.
                let mut input = String::new();
                std::io::stdin().read_to_string(&mut input).ok();
                let payload: Value = serde_json::from_str(&input).unwrap_or(Value::Null);
                // Every hook payload names the conversation it came from.
                // Reporting it is what lets a later restore hand this pane back
                // the same Claude session instead of a bare shell — so it is
                // worth doing on any hook that carries the flag, not just the
                // one whose message we are here for.
                if let (Some(pane), Some(session)) =
                    (pane.as_deref(), payload["session_id"].as_str())
                {
                    let _ = client.call(
                        "pane.set_claude_session",
                        json!({ "pane": pane, "session": session }),
                    );
                }
                // A SessionStart caused by compaction fires *inside* a turn:
                // the conversation id is new (recorded above, so restore still
                // works) but Claude is still busy. Passing the idle report on
                // would flip a working pane to idle and end its turn early, so
                // stop here.
                if payload["hook_event_name"].as_str() == Some("SessionStart")
                    && payload["source"].as_str() == Some("compact")
                {
                    return Ok(());
                }
                // Most events carry a human-readable `message`; StopFailure
                // carries `error` (the kind) and `error_details` instead.
                let message = payload["message"].as_str().map(String::from).or_else(|| {
                    let kind = payload["error"].as_str()?;
                    let details = payload["error_details"].as_str().unwrap_or("");
                    let text = if details.is_empty() { kind.to_string() } else { format!("{kind}: {details}") };
                    Some(text.chars().take(200).collect())
                });
                let event = payload["hook_event_name"].as_str().map(String::from);
                (title.or(event).or(Some("Claude Code".into())), body.or(message))
            } else {
                (title, body)
            };
            // Fire-and-forget: ignore errors so an agent hook never fails.
            let _ = client.call(
                "notify.set",
                json!({ "pane": pane, "kind": kind, "title": title, "body": body }),
            );
            return Ok(());
        }
    };

    if cli.json {
        println!("{}", serde_json::to_string_pretty(&result)?);
    } else if !result.is_null() {
        println!("{}", serde_json::to_string(&result)?);
    }
    Ok(())
}
