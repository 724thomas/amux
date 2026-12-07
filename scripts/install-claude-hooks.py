#!/usr/bin/env python3
"""~/.claude/settings.json에 amux 상태 연동 hook을 설치합니다 (리눅스·맥·윈도우 공용).

amux 가 관리하는 hook(명령이 `amux notify` 로 시작하는 것)만 바꾸고, 사용자가 따로
넣은 hook 과 다른 설정은 그대로 둡니다. 그래서 여러 번 실행해도 결과가 같고, 직접
추가한 Stop 게이트 같은 hook 이 재설치 때 사라지지 않습니다. 원본은 시각이 붙은
백업(settings.json.bak-amux-YYYYMMDD-HHMMSS)으로 남깁니다.

`amux notify` 는 hook 으로 돌 때 어떤 경우에도 exit 0 으로 끝납니다: 앱이 꺼져 있거나,
amux pane 밖의 Claude 세션이라 `AMUX_PANE_ID` 가 없거나, 인자가 틀려도 그렇습니다
(Claude Code 는 Stop/UserPromptSubmit hook 의 exit 2 를 '막기'로 읽기 때문). 그래서 셸별
`2>/dev/null || true` 같은 군더더기 없이 모든 OS에서 같은 명령을 씁니다. 윈도우에서
hook 은 Git Bash 가 있으면 bash, 없으면 PowerShell 로 돌며, 둘 다 큰따옴표를 받습니다.

옵션:
  --dry-run    바꿀 hooks 를 출력만 하고 파일은 건드리지 않음
  --uninstall  amux 가 관리하는 hook 만 지움
  --no-stop    Stop hook 을 설치하지 않음 (자체 Stop hook 이 `amux notify --kind done`
               을 직접 부르는 경우. 둘 다 있으면 게이트가 막아도 '완료' 가 먼저 뜬다)
"""

import argparse
import datetime
import json
import os
import re
import shutil
import sys
from pathlib import Path

SETTINGS = Path.home() / ".claude" / "settings.json"

# 윈도우의 hook 셸(Git Bash, 없으면 PowerShell)과 POSIX 셸 모두 받는 따옴표.
Q = '"' if os.name == "nt" else "'"

# --from-claude-hook 은 원래 hook 이 stdin 으로 주는 JSON 에서 사람이 읽을 메시지를
# 꺼내려고 붙였는데, 같은 JSON 에 session_id 도 들어 있다. amux 는 그 값을 pane 에
# 기록해 두었다가, 나중에 배치를 복구할 때 `claude --resume <id>` 로 그 대화를
# 그대로 돌려준다. 그래서 세션 id 가 바뀌는 순간(SessionStart: 시작/재개/clear/
# compact)과, 이미 돌던 세션도 잡을 수 있는 순간(UserPromptSubmit)에 붙인다.
# PostToolUse 에는 일부러 붙이지 않는다 - 도구 호출마다 불리는데 그 사이에
# session_id 가 바뀌지는 않으므로 낭비다.
#
# StopFailure: API 오류(사용량 한도, 서버 오류 등)로 턴이 끝나면 Stop 이 오지 않아
# pane 이 '작업 중'으로 남는다. 대신 주의 상태로 바꿔 사람이 보게 한다.
# SessionEnd: Claude 가 정상 종료했음을 알린다. 엔진은 이것 없이 작업 중에 앱이 끝나면
# 비정상 종료로 본다.
# 앱이 멈춰 소켓이 응답하지 않으면 hook 이 기본 제한(최대 600초)까지 매 도구 호출을 붙잡는다.
# 상태 알림은 몇 밀리초면 끝나므로 짧게 끊는다.
HOOK_TIMEOUT = 5


def _shell(cmd: str) -> dict:
    return {"type": "command", "command": cmd, "timeout": HOOK_TIMEOUT}


def _exec(*args: str) -> dict:
    # exec 형식: 셸을 거치지 않으므로 따옴표·한글·셸 차이가 없다. "amux" 는 PATH 에서 찾는다.
    return {"type": "command", "command": "amux", "args": list(args), "timeout": HOOK_TIMEOUT}


AMUX_HOOKS = {
    "SessionStart": _shell("amux notify --kind idle --from-claude-hook"),
    "UserPromptSubmit": _shell("amux notify --kind progress --from-claude-hook"),
    "PostToolUse": _shell("amux notify --kind progress"),
    "Notification": _shell("amux notify --kind attention --from-claude-hook"),
    "Stop": _shell(f"amux notify --kind done --title {Q}Claude Code{Q} --body {Q}작업이 끝났습니다{Q}"),
    # 본문은 CLI 가 payload 의 error/error_details 에서 채운다(--body 를 주면 그것이 우선).
    "StopFailure": _exec("notify", "--kind", "attention", "--title", "Claude API 오류", "--from-claude-hook"),
    # session_id 를 다시 기록하지 않도록 --from-claude-hook 은 붙이지 않는다.
    "SessionEnd": _exec("notify", "--kind", "idle"),
}

_AMUX_SHELL_RE = re.compile(r"""(^|[\s;&|(])["']?(\S*[\\/])?amux(\.exe)?["']?\s+notify\b""", re.IGNORECASE)


class Malformed(Exception):
    pass


def is_amux_hook(h) -> bool:
    """amux 가 설치한 hook 인지: shell 형식이든 exec 형식이든 `amux notify` 를 부르는 것."""
    if not isinstance(h, dict) or h.get("type") != "command":
        return False
    cmd = str(h.get("command", "")).strip()
    args = h.get("args")
    if isinstance(args, list):
        exe = re.split(r"[\\/]", cmd.strip("\"'"))[-1].lower()
        return exe in ("amux", "amux.exe") and bool(args) and str(args[0]) == "notify"
    return bool(_AMUX_SHELL_RE.search(cmd))


def _mentions(h, needle: str) -> bool:
    if not isinstance(h, dict):
        return False
    return needle in str(h.get("command", "")) or any(needle in str(a) for a in h.get("args") or [])


def merge(settings: dict, install: bool, skip: set) -> dict:
    """amux 관리 hook 만 교체한다. 위치는 처음 발견된 그룹 자리에 둔다(없으면 끝에)."""
    hooks = settings.setdefault("hooks", {})
    if not isinstance(hooks, dict):
        raise Malformed("hooks 가 객체가 아닙니다")
    for event, handler in AMUX_HOOKS.items():
        groups = hooks.get(event, [])
        if not isinstance(groups, list) or not all(isinstance(g, dict) for g in groups):
            raise Malformed(f"hooks.{event} 형식이 이상합니다")
        kept, first = [], None
        for g in groups:
            inner = g.get("hooks", [])
            if not isinstance(inner, list):
                raise Malformed(f"hooks.{event}[].hooks 가 배열이 아닙니다")
            rest = [h for h in inner if not is_amux_hook(h)]
            if len(rest) != len(inner) and first is None:
                first = len(kept)
            if rest or not inner:
                kept.append({**g, "hooks": rest} if len(rest) != len(inner) else g)
        # 자체 Stop 게이트(stop_gate.py)가 이미 done 을 알리면 amux 의 Stop 은 넣지 않는다.
        gate_present = event == "Stop" and any(
            _mentions(h, "stop_gate") for g in kept for h in g.get("hooks", [])
        )
        if install and event not in skip and not gate_present:
            entry = {"matcher": "", "hooks": [handler]}
            kept.insert(first if first is not None else len(kept), entry)
        if kept:
            hooks[event] = kept
        else:
            hooks.pop(event, None)
    if not hooks:
        settings.pop("hooks", None)
    return settings


def main():
    ap = argparse.ArgumentParser(description="amux 상태 연동 hook 설치/제거")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--uninstall", action="store_true")
    ap.add_argument("--no-stop", action="store_true")
    a = ap.parse_args()

    existed = SETTINGS.exists()
    # 한글 윈도우의 기본 인코딩(cp949)으로 읽고 쓰면 settings.json 이 깨진다. 항상 UTF-8.
    original = SETTINGS.read_text(encoding="utf-8-sig") if existed else "{}"
    try:
        settings = json.loads(original)
        if not isinstance(settings, dict):
            raise Malformed("settings.json 이 객체가 아닙니다")
        before = json.dumps(settings, sort_keys=True)
        skip = {"Stop"} if a.no_stop else set()
        merged = merge(settings, install=not a.uninstall, skip=skip)
    except (ValueError, Malformed) as e:
        print(f"settings.json 을 고치지 않았습니다: {e}", file=sys.stderr)
        sys.exit(1)
    text = json.dumps(merged, indent=2, ensure_ascii=False) + "\n"

    if a.dry_run:
        print(json.dumps(merged.get("hooks", {}), indent=2, ensure_ascii=False))
        return
    # 바뀐 게 없으면 쓰지 않는다: 쓰는 순간 실행 중인 모든 세션이 설정을 다시 읽는다.
    if existed and json.dumps(merged, sort_keys=True) == before:
        print("바뀐 것이 없습니다. settings.json 은 그대로입니다.")
        return

    backup = None
    if existed:
        stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
        backup = SETTINGS.with_name(f"settings.json.bak-amux-{stamp}")
        shutil.copy(SETTINGS, backup)
    SETTINGS.parent.mkdir(parents=True, exist_ok=True)
    tmp = SETTINGS.with_name("settings.json.tmp-amux")
    tmp.write_text(text, encoding="utf-8")
    json.loads(tmp.read_text(encoding="utf-8"))  # 쓴 그대로 다시 읽히는지 확인
    os.replace(tmp, SETTINGS)
    action = "제거" if a.uninstall else "설치"
    if backup:
        print(f"{action} 완료. 백업: {backup}")
    else:
        print(f"{action} 완료. 새 설정 파일 생성: {SETTINGS}")
    print("실행 중인 Claude Code 세션도 다음 hook 실행부터 바뀐 설정을 씁니다.")


if __name__ == "__main__":
    main()
