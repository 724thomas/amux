"""install-claude-hooks.py 의 병합 규칙 테스트.  실행: python -X utf8 scripts/test_install_claude_hooks.py"""

import copy
import importlib.util
import json
import unittest
from pathlib import Path

_spec = importlib.util.spec_from_file_location(
    "install_claude_hooks", Path(__file__).with_name("install-claude-hooks.py")
)
inst = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(inst)

USER_STOP = {"type": "command", "command": "python", "args": ["gate.py"]}
USER_PRE = {"type": "command", "command": "python", "args": ["guard.py"]}


def amux_cmds(settings, event):
    return [h["command"] for g in settings.get("hooks", {}).get(event, []) for h in g["hooks"] if inst.is_amux_hook(h)]


class MergeRules(unittest.TestCase):
    def test_fresh_install_has_every_event_once(self):
        s = inst.merge({}, install=True, skip=set())
        for event in inst.AMUX_HOOKS:
            self.assertEqual(len(amux_cmds(s, event)), 1, event)

    def test_idempotent(self):
        once = inst.merge({}, install=True, skip=set())
        twice = inst.merge(copy.deepcopy(once), install=True, skip=set())
        self.assertEqual(json.dumps(once, sort_keys=True), json.dumps(twice, sort_keys=True))

    def test_old_shell_form_entries_are_replaced_not_duplicated(self):
        old = {"hooks": {"Stop": [{"matcher": "", "hooks": [
            {"type": "command", "command": "amux notify --kind done 2>/dev/null || true"}]}]}}
        s = inst.merge(old, install=True, skip=set())
        self.assertEqual(len(amux_cmds(s, "Stop")), 1)
        self.assertNotIn("2>/dev/null", amux_cmds(s, "Stop")[0])

    def test_user_hooks_survive_including_mixed_groups(self):
        old = {"hooks": {
            "Stop": [{"matcher": "", "hooks": [{"type": "command", "command": "amux notify --kind done"}, USER_STOP]}],
            "PreToolUse": [{"matcher": "Bash|PowerShell", "hooks": [USER_PRE]}],
        }, "permissions": {"defaultMode": "auto"}}
        s = inst.merge(old, install=True, skip=set())
        stop_all = [h for g in s["hooks"]["Stop"] for h in g["hooks"]]
        self.assertIn(USER_STOP, stop_all)
        self.assertEqual(len(amux_cmds(s, "Stop")), 1)
        self.assertEqual(s["hooks"]["PreToolUse"], [{"matcher": "Bash|PowerShell", "hooks": [USER_PRE]}])
        self.assertEqual(s["permissions"], {"defaultMode": "auto"})

    def test_uninstall_removes_only_amux(self):
        s = inst.merge({"hooks": {"Stop": [{"matcher": "", "hooks": [USER_STOP]}]}}, install=True, skip=set())
        s = inst.merge(s, install=False, skip=set())
        self.assertEqual(s["hooks"], {"Stop": [{"matcher": "", "hooks": [USER_STOP]}]})

    def test_no_stop_leaves_custom_stop_handler_alone(self):
        s = inst.merge({"hooks": {"Stop": [{"matcher": "", "hooks": [USER_STOP]}]}}, install=True, skip={"Stop"})
        self.assertEqual(amux_cmds(s, "Stop"), [])
        self.assertEqual(len(amux_cmds(s, "StopFailure")), 1)

    def test_exec_form_amux_is_recognized(self):
        self.assertTrue(inst.is_amux_hook({"type": "command", "command": r"C:\bin\amux.exe", "args": ["notify", "--kind", "done"]}))
        self.assertTrue(inst.is_amux_hook({"type": "command", "command": r'"C:\Program Files\amux\amux.exe" notify --kind idle'}))
        self.assertTrue(inst.is_amux_hook({"type": "command", "command": "/usr/bin/amux notify --kind done"}))
        self.assertFalse(inst.is_amux_hook(USER_STOP))
        self.assertFalse(inst.is_amux_hook({"type": "command", "command": "amux-phone --tls"}))

    def test_stop_gate_suppresses_amux_stop(self):
        gate = {"type": "command", "command": "python", "args": ["-c", "... stop_gate.py ..."]}
        s = inst.merge({"hooks": {"Stop": [{"matcher": "", "hooks": [gate]}]}}, install=True, skip=set())
        self.assertEqual(amux_cmds(s, "Stop"), [], "a merged stop gate already reports done")

    def test_keeps_position_of_existing_amux_entry(self):
        other = {"type": "command", "command": "python log.py"}
        s = inst.merge({"hooks": {"PostToolUse": [
            {"matcher": "Bash", "hooks": [other]},
            {"matcher": "", "hooks": [{"type": "command", "command": "amux notify --kind progress"}]},
            {"matcher": "Edit", "hooks": [other]},
        ]}}, install=True, skip=set())
        self.assertEqual([g["matcher"] for g in s["hooks"]["PostToolUse"]], ["Bash", "", "Edit"])

    def test_malformed_settings_are_refused(self):
        with self.assertRaises(inst.Malformed):
            inst.merge({"hooks": {"Stop": "amux notify --kind done"}}, install=True, skip=set())
        with self.assertRaises(inst.Malformed):
            inst.merge({"hooks": []}, install=True, skip=set())

    def test_stopfailure_and_sessionend_are_exec_form(self):
        s = inst.merge({}, install=True, skip=set())
        for event in ("StopFailure", "SessionEnd"):
            h = s["hooks"][event][0]["hooks"][0]
            self.assertEqual(h["command"], "amux")
            self.assertEqual(h["args"][0], "notify")
        self.assertNotIn("--from-claude-hook", s["hooks"]["SessionEnd"][0]["hooks"][0]["args"])


if __name__ == "__main__":
    unittest.main()
