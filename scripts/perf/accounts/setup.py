"""A throw-away HOME with two fake Claude logins, for trying accounts (run.py).

usage: setup.py LAB [bare|signed]
  LAB/home/.claude      the main folder: account A (fake), a few settings, one
                        skill, amux's own hooks
  LAB/home/.claude.json A's app state, plus from the person's own file the UI
                        choices (allow-listed, no login, no ids) and Claude
                        Code's feature flags: it fetches those from a server
                        this lab cannot reach, and without them its question
                        about another account's conversation is off
  LAB/home/.local/bin/claude  the real CLI, except: `auth login` signs in at
                        once, as the fake account LAB/next-login names (b), and
                        the usage question is answered from LAB/usage.json
  LAB/work              a trusted git repository
bare: B gets no feature flags, as an account just added has none.
signed: B is registered in amux and signed in already.
"""
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

LAB, WITH = Path(sys.argv[1]).absolute(), sys.argv[2:]
REPO = Path(__file__).absolute().parents[3]
HOME = LAB / "home"
MAIN = HOME / ".claude"
REAL = os.path.realpath(shutil.which("claude"))
now = int(time.time())


def login(letter):
    n = letter.lower()
    uuid = f"{n * 8}-{n * 4}-4{n * 3}-8{n * 3}-{n * 12}"
    org = f"{n * 7}1-{n * 4}-4{n * 3}-8{n * 3}-{n * 12}"
    credentials = {
        "claudeAiOauth": {
            "accessToken": f"sk-ant-oat01-FAKE-TOKEN-{letter * 4}",
            "refreshToken": f"sk-ant-ort01-FAKE-TOKEN-{letter * 4}",
            "expiresAt": (now + 7 * 3600) * 1000,
            "refreshTokenExpiresAt": (now + 20 * 86400) * 1000,
            "scopes": ["user:file_upload", "user:inference", "user:mcp_servers", "user:profile", "user:sessions:claude_code"],
            "subscriptionType": "max",
            "rateLimitTier": "default_claude_max_20x",
            "accountUuid": uuid,
            "organizationUuid": org,
        }
    }
    account = {
        "accountUuid": uuid,
        "emailAddress": f"fake-{n}@example.com",
        "organizationUuid": org,
        "organizationName": f"Fake Org {letter}",
        "organizationType": "claude_max",
        "displayName": f"Fake {letter}",
        "profileFetchedAt": now * 1000,
    }
    return credentials, account


def put(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, indent=2, ensure_ascii=False))
    path.chmod(0o600)


def program(name, text):
    path = HOME / ".local/bin" / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    path.chmod(0o755)


if LAB.exists():
    shutil.rmtree(LAB)
(MAIN / "skills/lab-skill").mkdir(parents=True)
(MAIN / "skills/lab-skill/SKILL.md").write_text("---\nname: lab-skill\ndescription: a skill only the main folder has\n---\nhello\n")
(MAIN / "CLAUDE.md").write_text("lab memory\n")
# Without `tui` Claude Code offers its fullscreen renderer in a dialog, and the
# first message of a new chat waits 15 s for the prompt under it (named.rs).
put(MAIN / "settings.json", {"cleanupPeriodDays": 365, "model": "opus", "tui": "fullscreen", "skipAutoPermissionPrompt": True, "hooks": {}})

UI = """autoUpdates autoUpdatesProtectedForNative copyOnSelect diffSidebarOpen editorMode effortCalloutV2Dismissed
hasCompletedClaudeInChromeOnboarding hasCompletedOnboarding hasResetAutoModeOptInForDefaultOffer hasSeenAutoDefaultNotice
hasSeenAutoDefaultNudge hasSeenAutoModeOutsideReadPrompt hasSeenTasksHint installMethod lastOnboardingVersion
lastReleaseNotesSeen officialMarketplaceAutoInstallAttempted officialMarketplaceAutoInstalled showExpandedTodos
showSpinnerTree theme migrationVersion opusProMigrationComplete sonnet1m45MigrationComplete sonnet46PickMoveDone
unpinFable5LaunchEffort unpinOpus47LaunchEffort unpinOpus48LaunchEffort""".split()
real = json.loads((Path.home() / ".claude.json").read_text())
flags = {k: v for k, v in real.items() if k.startswith(("cachedFeatureFlags", "cachedGrowthBook"))}
work = LAB / "work"
credentials, account = login("A")
put(MAIN / ".credentials.json", credentials)
put(HOME / ".claude.json", {**{k: real[k] for k in UI if k in real}, **flags, "oauthAccount": account, "projects": {str(work): {"hasTrustDialogAccepted": True}}})

# What signing in leaves behind, for the stand-in below: as whoever LAB/next-login
# names (the browser may be signed in as A already).
put(LAB / "login-a.json", {"credentials": credentials, "state": {"oauthAccount": account}})
credentials, account = login("B")
b_flags = {} if "bare" in WITH else flags
put(LAB / "login-b.json", {"credentials": credentials, "state": {"oauthAccount": account, **b_flags}})
(LAB / "next-login").write_text("b")
if "signed" in WITH:
    root = HOME / ".config/amux/claude-accounts"
    put(root / "b0b0b0b0/.credentials.json", credentials)
    put(root / "b0b0b0b0/.claude.json", {"oauthAccount": account, **b_flags})
    who = lambda n: {"email": f"fake-{n.lower()}@example.com", "org": f"Fake Org {n}", "plan": "Max 20x"}
    put(root / "accounts.json", {"version": 1, "main_login": who("A"), "accounts": [{"id": "b0b0b0b0", "name": "회사", "login": who("B")}]})

iso = lambda t: time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(t))
put(LAB / "usage.json", {
    "five_hour": {"utilization": 12, "resets_at": iso(now + 3 * 3600)},
    "seven_day": {"utilization": 35, "resets_at": iso(now + 4 * 86400)},
})
program("claude", f'''#!/usr/bin/python3 -I
import json, os, sys, time
args, lab, own = sys.argv[1:], {str(LAB)!r}, os.environ.get("CLAUDE_CONFIG_DIR")
if args[-2:] == ["auth", "login"]:
    print("Opening browser to sign in...", flush=True)
    time.sleep(3)
    login = json.load(open(lab + "/login-" + open(lab + "/next-login").read() + ".json"))
    with open(own + "/.credentials.json", "w") as f: json.dump(login["credentials"], f)
    os.chmod(own + "/.credentials.json", 0o600)
    state = json.load(open(own + "/.claude.json"))
    with open(own + "/.claude.json", "w") as f: json.dump(state | login["state"], f)
    print("Login successful.")
elif "--strict-mcp-config" in args and "-p" in args:
    sys.stdin.readline()
    limits = json.load(open(lab + "/usage.json"))
    print(json.dumps({{"type": "control_response", "response": {{"subtype": "success", "request_id": "usage", "response": {{"rate_limits": limits}}}}}}), flush=True)
    sys.stdin.read()
else:
    with open(lab + "/starts.log", "a") as f:
        f.write(json.dumps({{"t": round(time.time(), 2), "dir": own, "args": [a if len(a) < 200 else a[:40] + "..." for a in args]}}) + "\\n")
    os.execv({REAL!r}, ["claude"] + args)
''')
# Nothing may open a real browser from here.
program("xdg-open", '#!/bin/sh\necho "$@" >> "$HOME/opened"\n')

work.mkdir()
git = lambda *a: subprocess.run(["git", "-C", str(work), *a], check=True, capture_output=True, env={"HOME": str(HOME), "PATH": "/usr/bin:/bin"})
git("init", "-b", "main")
(work / "hello.txt").write_text("hello\n")
git("add", "-A")
git("-c", "user.name=lab", "-c", "user.email=lab@example.com", "commit", "-m", "start")
subprocess.run([sys.executable, str(REPO / "scripts/install-claude-hooks.py")], check=True, env={"HOME": str(HOME), "PATH": "/usr/bin:/bin"}, stdout=subprocess.DEVNULL)
(LAB / "mode").write_text("ok")
print("lab ready:", LAB)
