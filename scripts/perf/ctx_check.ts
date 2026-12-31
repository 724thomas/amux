// Checks for the chat header meter: replays recorded chat streams through the
// reducer and compares its [ctx] with a sum done here independently, then
// tests the meter's formatting rules. `bun scripts/perf/ctx_check.ts`
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { applyLine, contextWindowOf, createModel, noteContext } from "../../src/lib/chat/reducer";
import { ctxPercent, limitsShown, remaining, tone } from "../../src/lib/chat/meter";

let failed = 0;
function eq(what: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}: ${JSON.stringify(got)}${ok ? "" : ` (want ${JSON.stringify(want)})`}`);
}

// -- 1. recorded streams ---------------------------------------------------------
const root = "target/perf/e2e";
const logs: string[] = [];
for (const d of readdirSync(root)) {
  const dir = join(root, d);
  if (!statSync(dir).isDirectory()) continue;
  for (const f of readdirSync(dir)) if (f.endsWith(".jsonl")) logs.push(join(dir, f));
}
for (const path of logs) {
  const m = createModel();
  let wantTokens: number | null = null;
  let wantModel: string | null = null;
  let lastModelUsage: Record<string, { contextWindow?: number }> | null = null;
  let mainModels = new Set<string>();
  for (const raw of readFileSync(path, "utf8").split("\n")) {
    if (!raw.trim()) continue;
    let w: { dir?: string; line?: string };
    try {
      w = JSON.parse(raw);
    } catch {
      continue;
    }
    if (w.dir !== "out" || !w.line) continue;
    let o: any;
    try {
      o = JSON.parse(w.line);
    } catch {
      continue;
    }
    applyLine(m, o);
    // Independent: the main thread's last real reply.
    if (o.type === "assistant" && !o.parent_tool_use_id && o.message?.usage && o.message.model !== "<synthetic>") {
      const u = o.message.usage;
      const sum = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
      if (sum > 0) {
        wantTokens = sum;
        wantModel = o.message.model;
        mainModels.add(o.message.model);
      }
    }
    if (o.type === "result" && o.modelUsage) lastModelUsage = o.modelUsage;
  }
  const wantWindow = wantModel && lastModelUsage ? (lastModelUsage[wantModel]?.contextWindow ?? null) : null;
  const name = path.split("/").slice(-2).join("/");
  const others = lastModelUsage ? Object.keys(lastModelUsage).filter((k) => k !== wantModel) : [];
  console.log(`\n${name}: main ${[...mainModels].join(",")}, other models in modelUsage: ${others.join(",") || "none"}`);
  eq("  ctxTokens", m.ctxTokens, wantTokens);
  eq("  ctxModel", m.ctxModel, wantModel);
  eq("  ctxWindow", m.ctxWindow, wantWindow);
  console.log(`  -> [ctx:${ctxPercent(m.ctxTokens, m.ctxWindow)}%]`);
}

// -- 2. rules ------------------------------------------------------------------
console.log("\nrules");
eq("percent rounds like the status line", ctxPercent(4_999, 1_000_000), 0);
eq("percent rounds up at half", ctxPercent(5_000, 1_000_000), 1);
eq("percent of 1M", ctxPercent(123_456, 1_000_000), 12);
eq("percent capped", ctxPercent(2_000_000, 1_000_000), 100);
eq("percent unknown window", ctxPercent(1_000, null), null);
eq("percent no reply yet", ctxPercent(null, 1_000_000), null);
eq("tone 49/50/79/80", [tone(49), tone(50), tone(79), tone(80)], ["low", "mid", "mid", "high"]);
const now = 1_800_000_000;
eq("remaining days", remaining(now + 86400 + 14 * 3600 + 25 * 60 + 59, now), "1d 14h 25m");
eq("remaining hours", remaining(now + 3 * 3600 + 43 * 60, now), "3h 43m");
eq("remaining minutes", remaining(now + 43 * 60 + 30, now), "43m");
eq("remaining past", remaining(now - 10, now), "0m");
const usage = {
  fetched_at: now - 60,
  five_hour: { used_percentage: 87.4, resets_at: now + 3 * 3600 + 43 * 60 },
  seven_day: { used_percentage: 25.2, resets_at: now + 86400 + 14 * 3600 + 25 * 60 },
};
eq("limits both", limitsShown(usage, now), [
  { label: "5시간", pct: 87, when: "3h 43m" },
  { label: "주간", pct: 25, when: "1d 14h 25m" },
]);
eq("limits stale file hidden", limitsShown({ ...usage, fetched_at: now - 901 }, now), []);
eq("limits 15 min old still shown", limitsShown({ ...usage, fetched_at: now - 900 }, now).length, 2);
eq(
  "limits window past reset hidden",
  limitsShown({ ...usage, five_hour: { used_percentage: 99, resets_at: now } }, now).map((l) => l.label),
  ["주간"],
);
eq(
  "limits unused window has no time",
  limitsShown({ ...usage, five_hour: { used_percentage: 0, resets_at: null }, seven_day: null }, now),
  [{ label: "5시간", pct: 0, when: null }],
);
eq("limits no file", limitsShown(null, now), []);

eq(
  "window of the main model among several",
  contextWindowOf({ "claude-haiku-5-5": { contextWindow: 200000 }, "claude-opus-5-5": { contextWindow: 1000000 } }, "claude-opus-5-5"),
  1000000,
);
eq("window lone entry", contextWindowOf({ "claude-opus-5-5[1m]": { contextWindow: 1000000 } }, "opus"), 1000000);
eq("window none matching of two", contextWindowOf({ a: { contextWindow: 1 }, b: { contextWindow: 2 } }, "c"), null);

const m2 = createModel();
noteContext(m2, { model: "<synthetic>", usage: { input_tokens: 5 } });
eq("synthetic reply ignored", m2.ctxTokens, null);
noteContext(m2, { model: "claude-opus-5-5", usage: { input_tokens: 2, cache_creation_input_tokens: 300, cache_read_input_tokens: 40000, output_tokens: 999 } });
eq("history seed sums input and cache, not output", [m2.ctxTokens, m2.ctxModel], [40302, "claude-opus-5-5"]);
applyLine(m2, { type: "assistant", parent_tool_use_id: "toolu_sub", message: { model: "claude-haiku-5-5", usage: { input_tokens: 7 }, content: [] } });
eq("a subagent's reply leaves the main context alone", m2.ctxTokens, 40302);

console.log(failed ? `\n${failed} FAILED` : "\nall ok");
process.exit(failed ? 1 : 0);
