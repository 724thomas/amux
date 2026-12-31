// The project's Vite config plus an e2e driver, injected into the page only
// when VITE_AMUX_E2E is set: 1 for scripts/perf/e2e-driver.ts (two sessions on
// one file), subs for scripts/perf/e2e-subs.ts (subagents' cells), subslong for
// scripts/perf/e2e-subs-long.ts (a parent and three subagents, to watch). Used only by
// the trial amux launched for an end-to-end check; production builds use
// vite.config.ts and never see a driver.
import { homedir } from "node:os";
import { resolve } from "node:path";
import { defineConfig, mergeConfig, type Plugin } from "vite";
import base from "../../vite.config";

const DRIVERS: Record<string, string> = {
  "1": "e2e-driver.ts",
  subs: "e2e-subs.ts",
  subslong: "e2e-subs-long.ts",
  idle: "e2e-idle.ts",
  meter: "e2e-meter.ts",
  strip: "e2e-strip.ts",
  popfirst: "e2e-popfirst.ts",
  giveback: "e2e-giveback.ts",
  fullscreen: "e2e-fullscreen.ts",
  named: "e2e-named.ts",
  popoff: "e2e-popoff.ts",
  update: "e2e-update.ts",
  // With numbered phases (accounts2, ...), which the driver tells apart itself.
  accounts: "e2e-accounts.ts",
  sched: "e2e-schedules.ts",
  schedui: "e2e-schedules-ui.ts",
  trees: "e2e-worktrees.ts",
  // The same, built as if it were the previous install (2d55c62), so the
  // start screen shows what an available update looks like.
  "update-old": "e2e-update.ts",
  // README demo clips: a recording probe, then the clips themselves.
  demoprobe: "demo-probe.ts",
  demo: "demo-clips.ts",
};
const OLD_BUILD = {
  version: "0.5.0",
  commit: "2d55c62477696df16624e8c92d8226596a6b43d2",
  date: "2026-11-23T20:44:53+09:00",
  dirty: false,
};

const driver: Plugin = {
  name: "amux-e2e-driver",
  transformIndexHtml(html) {
    const name = process.env.VITE_AMUX_E2E ?? "";
    const file = DRIVERS[name] ?? DRIVERS[name.replace(/\d+$/, "")];
    if (!file) return html;
    return html.replace("</body>", `<script type="module" src="/scripts/perf/${file}"></script></body>`);
  },
};

export default defineConfig((env) => {
  const b = typeof base === "function" ? base(env) : base;
  const old = process.env.VITE_AMUX_E2E === "update-old" ? { __AMUX_BUILD__: JSON.stringify(OLD_BUILD) } : {};
  // Where the drivers find their sample folders (target/perf/<name>, demo projects).
  const places = { __REPO__: JSON.stringify(resolve(import.meta.dirname, "../..")), __HOME__: JSON.stringify(homedir()) };
  // No file is watched: the page is not to change under a running test, and with two or
  // three tests at a time the watchers a person may have (128) run out.
  const server = { watch: null };
  return mergeConfig(b, { plugins: [driver], server, define: { ...places, ...old } });
});
