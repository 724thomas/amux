// What the drivers run by scripts/perf/accounts/run.py share: talking to it,
// waiting, clicking, and comparing what is there with what should be.

export const LAB: string = import.meta.env.VITE_AMUX_LAB;
/** A trusted git repository in the lab. */
export const WORK = `${LAB}/work`;

const origFetch = window.fetch.bind(window);
/** Tell the runner something; its answer, "" for most. See `Report` in run.py. */
export async function ask(msg: string, data?: unknown): Promise<string> {
  const r = await origFetch(`http://127.0.0.1:${import.meta.env.VITE_AMUX_REPORT}/`, {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: JSON.stringify({ msg, data }),
  });
  return r.text();
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function until(what: string, f: () => unknown, ms = 40_000, step = 100) {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    if (await f()) return true;
    await sleep(step);
  }
  await ask("TIMEOUT", what);
  return false;
}

/** A picture of the window, RUN/<name>.png. */
export async function shot(name: string) {
  await sleep(500);
  await ask("shot", name);
}

/** The first of these on screen, with this text in it. */
export function find(sel: string, text?: string): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>(sel)].find(
    (e) => e.offsetParent !== null && (!text || (e.textContent ?? "").includes(text)),
  );
}

export async function click(sel: string, text?: string) {
  await until(`${sel} ${text ?? ""}`, () => find(sel, text), 8000);
  find(sel, text)?.click();
  await sleep(150);
}

/** Fill a field the way typing does. */
export async function fill(sel: string, value: string) {
  await until(sel, () => find(sel), 8000);
  const field = find(sel) as HTMLInputElement | HTMLTextAreaElement | undefined;
  if (!field) return;
  field.focus();
  field.value = value;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  await sleep(50);
}

/** Told apart at a glance in the report: "ok" or "WRONG". */
export async function expect(what: string, is: unknown, should: unknown) {
  const right = JSON.stringify(is) === JSON.stringify(should);
  await ask(right ? "ok" : "WRONG", right ? what : { what, is, should });
}

/** Run the phase this amux was started for, in its main window. */
export function start(phases: Record<string, () => Promise<void>>) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const label = (window as any).__TAURI_INTERNALS__?.metadata?.currentWindow?.label;
  const phase = phases[import.meta.env.VITE_AMUX_E2E];
  if (label !== "main" || !phase) return;
  window.addEventListener("error", (e) => void ask("page error", String(e.message)));
  window.addEventListener("unhandledrejection", (e) => void ask("page error", String(e.reason)));
  phase().then(
    () => ask("done"),
    (e) => ask("FAILED", String(e?.stack ?? e)),
  );
}
