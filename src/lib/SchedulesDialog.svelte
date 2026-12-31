<script lang="ts">
  // 예약: the schedules, what became of the past runs, and the form for one.
  // schedules.svelte.ts runs them, schedule.ts knows the times and the words.
  import { onMount, tick } from "svelte";
  import { accountColor, accountName, accountOf, accounts, severalAccounts } from "./accounts.svelte";
  import Dropdown from "./chat/Dropdown.svelte";
  import { folderExists } from "./ipc";
  import {
    atText,
    graceText,
    leftText,
    nextAt,
    outcomeText,
    plannedText,
    whenText,
    whyText,
    type Job,
    type Outcome,
    type Plan,
    type Run,
    type When,
  } from "./schedule";
  import { deleteJob, openRun, runningOf, runNow, saveJob, schedules, waiting } from "./schedules.svelte";
  import { activePane, askClose, clock, closeConfirm, dialogs, focusTerm } from "./state.svelte";

  let card = $state<HTMLDivElement>();
  onMount(() => card?.focus());

  function close() {
    dialogs.open = null;
    setTimeout(() => focusTerm(activePane()), 0);
  }

  // ---- the lists ----

  const TONE: Record<Outcome, string> = {
    running: "now",
    done: "good",
    same: "dim",
    missed: "dim",
    overlap: "dim",
    check: "bad",
    unable: "warn",
    limit: "warn",
    stopped: "warn",
    error: "bad",
    cut: "warn",
  };

  /** What a cell has to say, and what a click on its line is for. */
  const tip = (said = "") => `${said}\n눌러서 고치기, 지금 한 번 실행, 지우기`.trim();

  // ---- the form ----

  /** The own login, whose id is null: menus go by strings. */
  const MAIN = "main";
  const EVERY = [
    { value: "hour", label: "매시" },
    { value: "day", label: "매일" },
    { value: "weekday", label: "평일" },
    ...[..."일월화수목금토"].map((day, i) => ({ value: String(i), label: `${day}요일` })),
  ];
  const ON_ASK = [
    { value: "deny", label: "거부하고 계속" },
    { value: "wait", label: "사람을 기다리기" },
  ];
  const MODELS = [
    { value: "", label: "설정 그대로" },
    { value: "sonnet", label: "Sonnet" },
    { value: "opus", label: "Opus" },
    { value: "fable", label: "Fable" },
    { value: "haiku", label: "Haiku" },
  ];
  const EFFORTS = ["low", "medium", "high", "xhigh", "max"].map((v) => ({ value: v, label: `effort ${v}` }));

  let view = $state<"list" | "form">("list");
  /** The schedule in the form; null: a new one. */
  let editing = $state.raw<Job | null>(null);
  let form = $state(fields(null));
  /** The form as it was opened, to ask before changes are thrown away. */
  let opened = "";
  let nameField = $state<HTMLInputElement>();
  /** Saving was tried: from then on the form says what is missing. */
  let tried = $state(false);
  /** Looked for, and not there. */
  let noFolder = $state<string | null>(null);
  let busy = $state(false);

  function fields(job: Job | null) {
    const when: When = job?.when ?? { every: "weekday", hour: 9, minute: 0 };
    return {
      name: job?.name ?? "",
      folder: job?.folder ?? "~",
      every: when.every === "week" ? String(when.day) : when.every,
      hour: String(when.every === "hour" ? 9 : when.hour).padStart(2, "0"),
      minute: String(when.minute).padStart(2, "0"),
      command: job?.command ?? "",
      prompt: job?.prompt ?? "",
      onAsk: job?.onAsk ?? "deny",
      model: job ? (job.model ?? "") : "sonnet",
      effort: job?.effort ?? "medium",
      account: (job ? job.account : accounts.default) ?? MAIN,
    };
  }

  /** A click chooses the whole number, as Tab does: with its two digits there is
   *  no room to type another. */
  const whole = (e: MouseEvent & { currentTarget: HTMLInputElement }) => e.currentTarget.select();
  /** A number below this, or null while something else was typed. */
  const below = (max: number, typed: string) => (/^\d{1,2}$/.test(typed) && Number(typed) < max ? Number(typed) : null);
  const hour = $derived(below(24, form.hour));
  const minute = $derived(below(60, form.minute));
  const when = $derived.by((): When | null => {
    const { every } = form;
    if (minute === null) return null;
    if (every === "hour") return { every, minute };
    if (hour === null) return null;
    if (every === "day" || every === "weekday") return { every, hour, minute };
    return { every: "week", day: Number(every), hour, minute };
  });
  const problems = $derived({
    name: form.name.trim() ? "" : "이름을 적어 주세요",
    folder: !form.folder.trim() ? "폴더를 적어 주세요" : form.folder === noFolder ? "그런 폴더가 없습니다" : "",
    prompt: form.prompt.trim() ? "" : "시킬 일을 적어 주세요",
  });
  const running = $derived(editing ? runningOf(editing.id) : undefined);

  function openForm(job: Job | null) {
    editing = job;
    form = fields(job);
    opened = JSON.stringify(form);
    tried = false;
    noFolder = null;
    view = "form";
    void tick().then(() => nameField?.focus());
  }

  function toList() {
    view = "list";
    void tick().then(() => card?.focus());
  }

  async function save(run: boolean) {
    if (busy) return;
    busy = true;
    tried = true;
    try {
      const { folder } = form;
      noFolder = (await folderExists(folder)) ? null : folder;
      if (!when || Object.values(problems).some(Boolean)) {
        await tick();
        card?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus();
        return;
      }
      const plan: Plan = {
        name: form.name.trim(),
        folder: folder.trim(),
        when,
        command: form.command.trim(),
        prompt: form.prompt.trim(),
        onAsk: form.onAsk,
        model: form.model || null,
        effort: form.effort,
        account: form.account === MAIN ? null : form.account,
      };
      const id = await saveJob(editing?.id ?? null, plan);
      if (run) runNow(id);
      toList();
    } finally {
      busy = false;
    }
  }

  async function cancel() {
    const title = editing ? "고친 내용을 버릴까요?" : "적은 내용을 버릴까요?";
    if (JSON.stringify(form) === opened || (await ask(title, "저장하지 않은 내용은 남지 않습니다."))) toList();
  }

  async function remove() {
    if (!editing) return;
    if (!(await ask(`'${editing.name}' 예약을 지울까요?`, "지난 실행 기록은 남고, 실행 중인 것은 끝까지 갑니다."))) return;
    await deleteJob(editing.id);
    toList();
  }

  // ---- the keyboard stays in here ----

  /** The question takes the focus and does not bring it back. */
  async function ask(title: string, detail: string) {
    const from = document.activeElement;
    const sure = await askClose(title, detail);
    setTimeout(() => (from instanceof HTMLElement && from.isConnected ? from : card)?.focus(), 0);
    return sure;
  }

  /** The focus can have left, by Tab past the last button or with a button that
   *  is gone: back to the start. A key pressed meanwhile goes nowhere. */
  function holdFocus(e: Event) {
    if (closeConfirm.open || !(e.target instanceof Element)) return;
    if (!card?.contains(e.target)) e.stopPropagation();
    setTimeout(() => {
      if (!closeConfirm.open && !card?.contains(document.activeElement)) card?.focus();
    }, 0);
  }
</script>

<svelte:window onkeydowncapture={holdFocus} />

{#snippet problem(text: string)}
  {#if tried && text}<span class="sd-problem">{text}</span>{/if}
{/snippet}

<div
  class="sd-backdrop"
  role="presentation"
  onmousedown={(e) => {
    if (e.target !== e.currentTarget) return;
    e.preventDefault(); // the focus stays in the form
    if (view === "list") close();
  }}
>
  <div
    class="sd-card"
    class:form={view === "form"}
    bind:this={card}
    role="dialog"
    aria-modal="true"
    aria-labelledby="sd-title"
    tabindex="-1"
    onclick={holdFocus}
    onkeydown={(e) => {
      // Its keys stay here: none may reach a shortcut or a terminal behind.
      e.stopPropagation();
      if (e.key !== "Escape" || e.isComposing || e.keyCode === 229) return;
      if (view === "form") void cancel();
      else close();
    }}
  >
    <h2 id="sd-title">{view === "list" ? "예약" : editing ? "예약 고치기" : "새 예약"}</h2>
    {#if schedules.note}
      <p class="sd-note">{schedules.note}</p>
    {:else if schedules.ready && !schedules.owner}
      <p class="sd-note">다른 amux가 예약을 실행하고 있습니다. 여기서는 보기만 할 수 있습니다.</p>
    {/if}
    {#if schedules.owner && schedules.held}
      <p class="sd-note">
        지난 세션을 복구하거나 새 워크스페이스를 만들 때까지 예약을 멈춰 둡니다. 그동안 놓친 것은 그 뒤에 한 번 실행합니다.
      </p>
    {/if}

    {#if view === "list"}
      <div class="sd-body">
        {#if schedules.jobs.length}
          <table>
            <thead><tr><th>이름</th><th>언제</th><th>다음 실행</th><th>지난 결과</th></tr></thead>
            <tbody>
              {#each schedules.jobs as job (job.id)}
                {@const next = nextAt(job.when, clock.now)}
                <!-- Those skipped while one runs or waits would hide that one. -->
                {@const last = schedules.runs.find((r) => r.job === job.id && r.outcome !== "overlap")}
                {@const why = last && whyText(last)}
                <!-- The keyboard has the button in it. -->
                <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
                <tr class="sd-job" title={tip()} onclick={() => openForm(job)}>
                  <td class="sd-name" title={tip(job.name)}><button>{job.name}</button></td>
                  <td>{whenText(job.when)}</td>
                  <td title={tip(atText(next, clock.now))}>{leftText(next, clock.now)}</td>
                  {#if last}
                    <td class="sd-last" title={tip(why)}>
                      <span class={waiting(last) ? "warn" : TONE[last.outcome]}>{outcomeText(last, waiting(last))}</span
                      >{#if why}<span class="dim">, {why}</span>{/if}
                    </td>
                  {:else}
                    <td class="dim">아직 없음</td>
                  {/if}
                </tr>
              {/each}
            </tbody>
          </table>
        {:else if schedules.ready}
          <p>
            정해 둔 시각이 되면 amux가 뒤에서 Claude에게 일을 시키고, 끝나면 알려 줍니다. amux가 켜져 있을 때만 실행합니다.
            먼저 실행할 명령을 함께 적어 두면 그 결과가 지난번과 달라졌을 때만 Claude를 켭니다.
          </p>
        {/if}
        <button disabled={!schedules.owner} onclick={() => openForm(null)}>+ 새 예약</button>

        {#if schedules.runs.length}
          <h3>지난 실행</h3>
          <table>
            <thead><tr><th>예정</th><th>예약</th><th>결과</th><th>이유</th><th></th></tr></thead>
            <tbody>
              {#each schedules.runs as run (run.id)}
                {@const why = whyText(run)}
                <tr>
                  <td>{plannedText(run)}</td>
                  <td class="sd-name" title={run.name}>{run.name}</td>
                  <td class={waiting(run) ? "warn" : TONE[run.outcome]}>{outcomeText(run, waiting(run))}</td>
                  <td class="sd-why" title={why}><span>{why}</span></td>
                  <td>
                    {#if run.session}
                      <button
                        onclick={() => {
                          close();
                          openRun(run);
                        }}>열기</button
                      >
                    {/if}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        {/if}
      </div>
      <div class="sd-foot"><button class="sd-right" onclick={close}>닫기</button></div>
    {:else}
      <fieldset class="sd-body" disabled={!schedules.owner}>
        <label class="sd-row">
          <span>이름</span>
          <span class="sd-cell">
            <input
              bind:this={nameField}
              bind:value={form.name}
              maxlength="60"
              placeholder="예: 아침 변경 요약"
              spellcheck="false"
              aria-invalid={tried && problems.name !== ""}
            />
            {@render problem(problems.name)}
          </span>
        </label>
        <label class="sd-row">
          <span>폴더</span>
          <span class="sd-cell">
            <input bind:value={form.folder} spellcheck="false" aria-invalid={tried && problems.folder !== ""} />
            {@render problem(problems.folder)}
            <span class="sd-hint">명령과 Claude를 이 폴더에서 실행합니다.</span>
          </span>
        </label>
        <div class="sd-row" role="group" aria-label="언제">
          <span>언제</span>
          <div class="sd-cell">
            <div class="sd-picks">
              <Dropdown value={form.every} options={EVERY} onchange={(v) => (form.every = v)} />
              {#if form.every !== "hour"}
                <label><input class="sd-two" bind:value={form.hour} onclick={whole} inputmode="numeric" maxlength="2" aria-invalid={hour === null} />시</label>
              {/if}
              <label><input class="sd-two" bind:value={form.minute} onclick={whole} inputmode="numeric" maxlength="2" aria-invalid={minute === null} />분</label>
            </div>
            {#if when}
              <span class="sd-hint">{graceText(when)}</span>
            {:else}
              <span class="sd-problem">시는 0부터 23까지, 분은 0부터 59까지 적어 주세요</span>
            {/if}
          </div>
        </div>
        <label class="sd-row">
          <span>먼저 실행할 명령</span>
          <span class="sd-cell">
            <textarea
              class="sd-code"
              bind:value={form.command}
              rows="2"
              placeholder="예: git fetch -q && git log -20 --oneline origin/main"
              spellcheck="false"></textarea>
            <span class="sd-hint">
              출력이 지난번과 같으면 Claude를 켜지 않습니다. 달라지면 지난번과 이번 출력을 Claude에게 함께 보냅니다. 비워
              두면 매번 켭니다.
            </span>
          </span>
        </label>
        <label class="sd-row">
          <span>시킬 일</span>
          <span class="sd-cell">
            <textarea
              bind:value={form.prompt}
              rows="4"
              placeholder="예: 지난번과 달라진 커밋을 요약해 줘"
              spellcheck="false"
              aria-invalid={tried && problems.prompt !== ""}
            ></textarea>
            {@render problem(problems.prompt)}
          </span>
        </label>
        <div class="sd-row sd-up" role="group" aria-label="승인이 필요하면">
          <span>승인이 필요하면</span>
          <div class="sd-cell">
            <div class="sd-picks">
              <Dropdown value={form.onAsk} options={ON_ASK} onchange={(v) => (form.onAsk = v as Plan["onAsk"])} />
            </div>
            <span class="sd-hint">
              {form.onAsk === "deny"
                ? "폴더 안 파일 읽기와 Claude 설정에서 허용한 일만 합니다. 거부한 일은 기록에 남습니다."
                : "답하실 때까지 멈춰 있고, 그동안 이 예약의 다음 실행은 건너뜁니다."}
            </span>
          </div>
        </div>
        <div class="sd-row sd-up" role="group" aria-label="모델과 계정">
          <span>모델과 계정</span>
          <div class="sd-picks">
            <Dropdown
              value={form.model}
              options={MODELS.some((m) => m.value === form.model) ? MODELS : [...MODELS, { value: form.model, label: form.model }]}
              onchange={(v) => (form.model = v)}
            />
            <Dropdown value={form.effort} options={EFFORTS} onchange={(v) => (form.effort = v)} />
            {#if severalAccounts() || form.account !== MAIN}
              {@const own = form.account === MAIN ? null : form.account}
              <Dropdown
                value={form.account}
                options={[
                  ...accounts.accounts.map((a) => ({ value: a.id ?? MAIN, label: a.name, dot: accountColor(a.id) })),
                  ...(accountOf(own) ? [] : [{ value: form.account, label: accountName(own) }]),
                ]}
                onchange={(v) => (form.account = v)}
              />
            {/if}
          </div>
        </div>
        <div class="sd-hint">"지금 한 번 실행"은 저장한 뒤 바로 실행합니다. 바뀐 것이 없어도 실행합니다.</div>
      </fieldset>
      <div class="sd-foot">
        <button disabled={!schedules.owner || schedules.held || busy || running !== undefined} onclick={() => void save(true)}
          >{running ? "실행 중" : "지금 한 번 실행"}</button
        >
        {#if editing}
          <button class="danger" disabled={!schedules.owner || busy} onclick={() => void remove()}>지우기</button>
        {/if}
        <button class="sd-right" onclick={() => void cancel()}>취소</button>
        <button class="primary" disabled={!schedules.owner || busy} onclick={() => void save(false)}>저장</button>
      </div>
    {/if}
  </div>
</div>

<style>
  .sd-backdrop {
    position: fixed;
    inset: 0;
    z-index: 10000;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
    background: color-mix(in srgb, #000 45%, transparent);
  }
  .sd-card {
    /* For what has to be read all the same: --muted is too faint on this, and
       --red in some themes. */
    --dim: color-mix(in srgb, var(--text) 70%, var(--surface-3));
    --bad: color-mix(in srgb, var(--red) 85%, var(--text));
    display: flex;
    flex-direction: column;
    width: min(760px, 100%);
    max-height: 100%;
    padding: 20px 22px 16px;
    font-size: 0.85rem;
    line-height: 1.55;
    word-break: keep-all;
    overflow-wrap: anywhere;
    color: var(--text);
    background: var(--surface-3);
    border: 1px solid var(--border);
    border-radius: 12px;
    box-shadow: 0 18px 48px rgba(0, 0, 0, 0.45);
    outline: none;
  }
  .sd-card.form {
    width: min(640px, 100%);
  }
  h2 {
    margin: 0 0 8px;
    font-size: 1rem;
  }
  h3 {
    margin: 20px 0 4px;
    font-size: 0.9rem;
  }
  p {
    margin: 0 0 12px;
  }
  .sd-note {
    padding: 7px 10px;
    font-size: 0.8rem;
    border: 1px solid color-mix(in srgb, var(--yellow) 50%, transparent);
    border-radius: 6px;
  }
  /* Scrolls between the title and the buttons. The room around it is for its
     bar, and for the ring of a button at its edge. */
  .sd-body {
    min-width: 0;
    min-height: 0;
    margin: 0 -16px;
    padding: 0 16px 4px;
    overflow-y: auto;
    border: none;
  }

  table {
    width: 100%;
    margin-bottom: 10px;
    font-size: 0.8rem;
    border-collapse: collapse;
  }
  th,
  td {
    padding: 6px 12px 6px 0;
    text-align: left;
    vertical-align: top;
    white-space: nowrap;
    border-bottom: 1px solid var(--border);
  }
  th {
    font-size: 0.74rem;
    font-weight: 600;
    color: var(--dim);
    border-bottom-color: var(--border-2);
  }
  td:last-child {
    padding-right: 0;
  }
  .sd-name,
  .sd-last {
    max-width: 15em;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sd-last {
    max-width: 22em;
  }
  .sd-job {
    cursor: pointer;
  }
  .sd-job:hover {
    background: color-mix(in srgb, var(--accent) 14%, transparent);
  }
  .sd-why {
    width: 100%;
    white-space: normal;
  }
  .sd-why span {
    display: -webkit-box;
    overflow: hidden;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    line-clamp: 3;
  }
  .good {
    color: var(--green);
  }
  .dim {
    color: var(--dim);
  }
  .warn {
    color: var(--yellow);
  }
  .bad {
    color: var(--bad);
  }
  .now {
    color: var(--info);
  }

  .sd-row {
    display: grid;
    grid-template-columns: 9.5em minmax(0, 1fr);
    gap: 10px;
    margin-bottom: 9px;
  }
  .sd-row > :first-child {
    padding-top: 4px;
    color: var(--dim);
  }
  .sd-cell {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .sd-picks {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  /* All ten entries of 언제 above the end of the form, which would cut them
     off. The last menus open upward for the same reason. */
  .sd-picks :global(.dd-menu) {
    line-height: 1.3;
  }
  .sd-up :global(.dd-menu) {
    top: auto;
    bottom: calc(100% + 2px);
  }
  input,
  textarea {
    width: 100%;
    padding: 4px 9px;
    font: inherit;
    color: var(--text);
    background: var(--bg);
    border: 1px solid var(--border-2);
    border-radius: 6px;
    outline: none;
    resize: vertical;
  }
  input:focus,
  textarea:focus {
    border-color: var(--accent);
  }
  input::placeholder,
  textarea::placeholder {
    color: var(--dim);
  }
  [aria-invalid="true"] {
    border-color: var(--red);
  }
  .sd-two {
    width: 2.9em;
    margin-right: 5px;
    text-align: center;
  }
  .sd-code {
    font-family: ui-monospace, "JetBrains Mono", "D2Coding", monospace;
    font-size: 0.8rem;
  }
  .sd-hint {
    font-size: 0.78rem;
    color: var(--dim);
  }
  .sd-problem {
    font-size: 0.78rem;
    color: var(--bad);
  }

  .sd-foot {
    display: flex;
    gap: 8px;
    margin-top: 10px;
  }
  .sd-right {
    margin-left: auto;
  }
  button {
    flex-shrink: 0;
    padding: 5px 12px;
    font: inherit;
    font-size: 0.8rem;
    color: var(--text);
    background: transparent;
    border: 1px solid var(--border-2);
    border-radius: 6px;
    cursor: pointer;
  }
  button:hover:not(:disabled) {
    background: color-mix(in srgb, var(--text) 10%, transparent);
  }
  button:disabled {
    opacity: 0.5;
    cursor: default;
  }
  button.primary {
    font-weight: 700;
    color: var(--bg);
    background: var(--accent);
    border-color: var(--accent);
  }
  button.danger:hover:not(:disabled) {
    color: var(--bg);
    background: var(--red);
    border-color: var(--red);
  }
  td button {
    padding: 0 10px;
  }
  .sd-job button,
  .sd-job button:hover:not(:disabled) {
    max-width: 100%;
    padding: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    background: none;
    border: none;
  }
</style>
