// Checks for the chat's "작업 중" state and the compaction notice: replays
// recorded `claude -p` streams (turns-probe.py) through the reducer, with our
// own sends (`{"_sent": t}` lines) fed to noteUserSent, and a compaction in
// the shape `/compact` printed (compact-probe.py, 2026-12-07).
// `bun scripts/perf/turns_check.ts`
import { readFileSync } from "node:fs";
import { applyLine, createModel, noteControlSent, noteUserSent, type ChatModel } from "../../src/lib/chat/reducer";

let failed = 0;
function eq(what: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}: ${JSON.stringify(got)}${ok ? "" : ` (want ${JSON.stringify(want)})`}`);
}

/** Replay a recording; returns the status right after each init / result. */
function replay(path: string): { m: ChatModel; trail: string[] } {
  const m = createModel();
  m.status = "idle";
  const trail: string[] = [];
  for (const raw of readFileSync(path, "utf8").split("\n")) {
    if (!raw.trim()) continue;
    const obj = JSON.parse(raw);
    if ("_sent" in obj) {
      noteUserSent(m, "msg");
      trail.push(`sent:${m.status}`);
      continue;
    }
    applyLine(m, obj);
    if (obj.type === "system" && obj.subtype === "init") trail.push(`init:${m.status}`);
    if (obj.type === "result") trail.push(`result:${m.status}`);
  }
  return { m, trail };
}

// -- 1. second message absorbed into the running turn (tool call) --------------
{
  const { m, trail } = replay("target/perf/turns-tool.jsonl");
  console.log("  tool trail:", trail.join(" "));
  eq("absorbed: one result for two sends", trail.filter((t) => t.startsWith("result")).length, 1);
  eq("absorbed: idle after the turn", m.status, "idle");
  eq("absorbed: nothing pending", m.pendingTurns, 0);
}

// -- 2. second message ran as its own turn (text answer) -----------------------
{
  const { m, trail } = replay("target/perf/turns-text.jsonl");
  console.log("  text trail:", trail.join(" "));
  eq("own turn: two results", trail.filter((t) => t.startsWith("result")).length, 2);
  eq("own turn: working again at its init", trail.filter((t) => t.startsWith("init")).every((t) => t === "init:working"), true);
  eq("own turn: idle at the end", m.status, "idle");
}

// -- 3. a compaction ----------------------------------------------------------
{
  const m = createModel();
  m.status = "idle";
  m.ctxTokens = 31372;
  noteUserSent(m, "/compact");
  applyLine(m, { type: "system", subtype: "status", status: "compacting" });
  eq("compacting shown", m.compacting, true);
  applyLine(m, { type: "system", subtype: "status", status: null, compact_result: "success" });
  eq("compacting cleared by compact_result", m.compacting, false);
  applyLine(m, { type: "system", subtype: "init", session_id: "s" });
  applyLine(m, {
    type: "system",
    subtype: "compact_boundary",
    compact_metadata: { trigger: "manual", pre_tokens: 31372, post_tokens: 8319 },
  });
  const notices = () => m.items.filter((i) => i.kind === "notice").map((i) => (i as { text: string }).text);
  eq("manual notice", notices().at(-1), "대화를 요약했습니다 (3.1만 → 8,319 토큰). 그 앞의 내용은 요약으로만 남아 있습니다.");
  eq("[ctx] drops to post_tokens", m.ctxTokens, 8319);
  // The summary line can quote an earlier interrupt marker: no "중지했습니다".
  applyLine(m, { type: "user", isSynthetic: true, message: { role: "user", content: "Summary ... [Request interrupted by user] ..." } });
  applyLine(m, { type: "user", isReplay: true, message: { role: "user", content: "/compact" } });
  eq("no false 중지 notice", notices().includes("중지했습니다."), false);
  applyLine(m, { type: "result", subtype: "success", result: "", session_id: "s" });
  eq("idle after the compact turn", m.status, "idle");

  const a = createModel();
  a.status = "working";
  applyLine(a, { type: "system", subtype: "status", status: "compacting" });
  applyLine(a, { type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "auto", pre_tokens: 470257, post_tokens: 61234 } });
  const an = a.items.filter((i) => i.kind === "notice").map((i) => (i as { text: string }).text);
  eq("auto notice", an.at(-1), "대화가 길어져 앞부분을 자동으로 요약했습니다 (47.0만 → 6.1만 토큰). 그 앞의 내용은 요약으로만 남아 있습니다.");
  eq("compacting cleared by the boundary", a.compacting, false);

  // A status line that only reports a mode change leaves compacting alone.
  const b = createModel();
  applyLine(b, { type: "system", subtype: "status", status: "compacting" });
  applyLine(b, { type: "system", subtype: "status", permissionMode: "plan" });
  eq("mode-only status keeps compacting", b.compacting, true);

  // A real interrupt marker still says so.
  const c = createModel();
  applyLine(c, { type: "user", message: { role: "user", content: "[Request interrupted by user]" } });
  eq("real interrupt still noticed", c.items.some((i) => i.kind === "notice" && (i as { text: string }).text === "중지했습니다."), true);
}

// -- 4. a stop while no turn is on, at the card of a subagent in the background --
{
  const begins: Record<string, (m: ChatModel) => void> = {
    "the next message": (m) => noteUserSent(m, "msg"),
    "a turn Claude begins by itself": (m) => applyLine(m, { type: "system", subtype: "init", session_id: "s" }),
    "the next card": (m) => applyLine(m, { type: "control_request", request_id: "r", request: { subtype: "can_use_tool", tool_name: "Write", input: {} } }),
  };
  const [between, within] = [createModel(), createModel()];
  noteUserSent(within, "msg");
  for (const m of [between, within]) noteControlSent(m, "stop", "interrupt");
  eq("stopped between two turns", between.interrupting, true);
  for (const [what, begin] of Object.entries(begins)) {
    const m = structuredClone(between);
    begin(m);
    eq(`${what} can be stopped again`, m.interrupting, false);
    begin(within);
  }
  eq("a stop in a turn lasts to its end", within.interrupting, true);
  applyLine(within, { type: "result", subtype: "error_during_execution" });
  const turn = within.items.findLast((i) => i.kind === "turn");
  eq("and is what ended it", [within.interrupting, turn?.kind === "turn" && turn.interrupted], [false, true]);
}

console.log(failed ? `\n${failed} FAILED` : "\nall ok");
process.exit(failed ? 1 : 0);
