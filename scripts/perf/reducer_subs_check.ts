// The reducer's subagent bookkeeping, as plain functions (no window):
// the files pop-out window's copy drops finished subagents at a turn start,
// look-only tools give the files panel no new look, and a subagent that never
// finished keeps its calls.
import { applyExit, applyLine, createModel, dropFinishedSubs } from "../../src/lib/chat/reducer";

const out: string[] = [];
const check = (name: string, ok: boolean, info?: unknown) =>
  out.push((ok ? "PASS " : "FAIL ") + name + (info === undefined ? "" : " " + JSON.stringify(info)));

const m = createModel();
const line = (o: unknown) => applyLine(m, o as never);
const agent = (id: string) => line({ type: "assistant", message: { id: "m" + id, content: [{ type: "tool_use", id, name: "Agent", input: { description: id, prompt: "x" } }] } });
const started = (id: string) => line({ type: "system", subtype: "task_started", tool_use_id: id, description: id, subagent_type: "general-purpose", is_backgrounded: true, task_type: "local_agent" });
const call = (parent: string, id: string, name: string, input: unknown) =>
  line({ type: "assistant", parent_tool_use_id: parent, message: { id: "m" + id, content: [{ type: "tool_use", id, name, input }] } });
const result = (parent: string, id: string) =>
  line({ type: "user", parent_tool_use_id: parent, message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } });

line({ type: "system", subtype: "init", session_id: "s", model: "m", cwd: "/w" });
agent("A"); started("A"); agent("B"); started("B");
const big = "x".repeat(200_000);
call("A", "w1", "Write", { file_path: "/w/big.txt", content: big }); result("A", "w1");
call("B", "e1", "Edit", { file_path: "/w/n.txt", old_string: "a", new_string: "b" }); result("B", "e1");
line({ type: "system", subtype: "task_notification", tool_use_id: "A", status: "completed" });

const seq0 = m.fileSeq;
for (let i = 0; i < 5; i++) { call("B", "r" + i, i % 2 ? "Grep" : "Read", { file_path: "/w/n.txt" }); result("B", "r" + i); }
check("five Read/Grep results of a subagent leave fileSeq alone", m.fileSeq === seq0, { before: seq0, after: m.fileSeq });
call("B", "b1", "Bash", { command: "ls" }); result("B", "b1");
check("its Bash result bumps fileSeq", m.fileSeq === seq0 + 1);
check("no look call is left pending", Object.keys(m.subLooks).length === 0, m.subLooks);

check("both subagents are kept before the turn starts", Object.keys(m.subs).sort().join() === "A,B");
dropFinishedSubs(m);
check("a turn start drops the finished one (its 200 KB Write too)", !m.subs.A && !!m.subs.B, Object.keys(m.subs));
check("the per-file counts stay", m.subTouched["/w/big.txt"] === 1 && m.subTouched["/w/n.txt"] === 1, m.subTouched);

call("B", "r9", "Read", { file_path: "/w/n.txt" });
applyExit(m, "0");
check("Claude's exit clears look calls that never got a result", Object.keys(m.subLooks).length === 0);
check("and marks the working one finished", m.subs.B?.finished === true);

for (const l of out) console.log(l);
process.exit(out.some((l) => l.startsWith("FAIL")) ? 1 : 0);
