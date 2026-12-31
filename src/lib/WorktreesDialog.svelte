<script lang="ts">
  // 작업 폴더 (palette): the `git worktree` folders on this computer, which may go
  // and why the others stay, and removing one after a last look at what is in it.
  // Nothing goes by itself, and nothing without the question at the bottom of
  // this file: git deletes what it does not track without a word.
  import { onMount, tick } from "svelte";
  import { openChatInNewTab } from "./chat/chat.svelte";
  import Dropdown from "./chat/Dropdown.svelte";
  import { normPath } from "./chat/paths";
  import {
    focusPane,
    folderExists,
    openTab,
    worktreeContents,
    worktreeKeep,
    worktreeRemove,
    worktreesList,
    type WorkRepo,
    type WorkTree,
    type WorkTreeContents,
  } from "./ipc";
  import { setWorkBase, setWorkRoots, settings } from "./settings.svelte";
  import { activePane, app, closeConfirm, dialogs, focusTerm, paneInfo, paneOfTab } from "./state.svelte";
  import { branchName, bySize, dayText, looseName, looseText, moreText, rebuiltText, sizeText, whyText, whyTitle } from "./worktrees";

  const GROUPS = [
    { verdict: "free", title: "지워도 됨", about: "커밋이 다른 곳에 남아 있고, 1시간 안에 바뀌지 않았습니다" },
    { verdict: "check", title: "확인하고 지우기", about: "커밋은 남지만, git에 없는 파일이 함께 지워집니다" },
    { verdict: "keep", title: "남겨 둠", about: "쓰는 중이거나 남은 일이 있습니다. 1시간 안에 바뀐 폴더도 여기에 둡니다" },
  ];

  let repos = $state<WorkRepo[]>([]);
  /** null until the first list is in. */
  let trees = $state<WorkTree[] | null>(null);
  /** What is in each folder, by its path. Missing: not looked at yet; a text: why it cannot go. */
  let contents = $state<Record<string, WorkTreeContents | string>>({});
  let reading = $state(false);
  /** The folder that is being marked to stay, or not to. */
  let marking = $state("");
  let error = $state("");
  /** What was just removed, until the next click. */
  let removed = $state("");
  const groups = $derived(
    GROUPS.map((g) => ({
      ...g,
      trees: (trees ?? []).filter((t) => t.verdict === g.verdict).sort((a, b) => a.changed_ms - b.changed_ms),
    })).filter((g) => g.trees.length),
  );

  let setup = $state(false);
  let newRoot = $state("");
  let rootError = $state("");
  const guessed = (repo: WorkRepo) => repo.base !== null && repo.base !== settings.workBases[repo.path];
  const guesses = $derived(repos.filter(guessed).length);

  /** "이 폴더를 지울까요?", from the click to the answer. */
  interface Question {
    tree: WorkTree;
    /** The repository's name, which may be off the list before the folder is. */
    repo: string;
    /** Read when it opens. Its `lost` is what is on screen and what is agreed to. */
    contents: WorkTreeContents | null;
    looking: boolean;
    agreed: boolean;
    working: "remove" | "keep" | null;
    error: string;
  }
  let question = $state<Question | null>(null);

  let card = $state<HTMLDivElement>();
  let body = $state<HTMLDivElement>();
  let sheet = $state<HTMLDivElement>();
  let cancelButton = $state<HTMLButtonElement>();
  /** Each folder's row, by its path. */
  const rows: Record<string, HTMLTableRowElement | null> = {};

  onMount(() => {
    card?.focus();
    void read();
    return () => (latest = NaN); // equal to nothing: nobody is there for the rest
  });

  function close() {
    dialogs.open = null;
    setTimeout(() => focusTerm(activePane()), 0);
  }

  let latest = 0;
  /** Read the list (again). The one on screen stays until the new one is in. */
  async function read() {
    const mine = ++latest;
    reading = true;
    try {
      const found = await worktreesList(settings.workRoots, settings.workBases);
      if (mine !== latest) return;
      const focused = Object.keys(rows).find((path) => rows[path]?.contains(document.activeElement));
      ({ repos, trees } = found);
      error = "";
      reading = false;
      void measure(mine);
      if (focused) await focusOn(focused); // its row may be in another group now
    } catch (e) {
      if (mine !== latest) return;
      error = `작업 폴더를 찾지 못했습니다: ${e}`;
      reading = false;
    }
  }

  /** How big each folder is, one after the other, those that may go first. */
  async function measure(mine: number) {
    for (const { path } of groups.flatMap((g) => g.trees)) {
      const inside = await worktreeContents(path).catch(String);
      if (mine !== latest) return;
      contents[path] = inside;
    }
  }

  /** When what had the keyboard is gone: on to the folder's last button,
   *  wherever that is now, or the list. */
  async function focusOn(path: string) {
    await tick();
    if (question || card?.contains(document.activeElement)) return;
    (rows[path]?.querySelector<HTMLElement>("button:last-child") ?? card)?.focus();
  }

  const repoOf = (tree: WorkTree) => repos.find((r) => r.path === tree.repo);

  /** Go to the pane that is in the folder, or open a tab there. */
  async function open(tree: WorkTree, repo: string) {
    const folder = `${normPath(tree.path)}/`;
    const there = app.snapshot?.panes.find((p) => !p.exited && `${normPath(p.meta.cwd ?? "")}/`.startsWith(folder));
    const here = activePane();
    try {
      if (there) {
        await focusPane(there.id);
      } else {
        const account = (here && paneInfo(here)?.claude_account) || null;
        const { tab } = await openTab({ name: `${tree.name} ${repo}`, folder: tree.path, account, show: true });
        if (settings.chatByDefault) void openChatInNewTab(() => paneOfTab(tab));
      }
      close();
    } catch (e) {
      if (question) question.error = String(e);
      else error = String(e);
    }
  }

  /** 늘 남겨 두기, or 풀기. */
  async function mark({ path }: WorkTree, keep: boolean) {
    marking = path; // until the list says where it belongs now
    try {
      await worktreeKeep(path, keep);
      await read();
    } catch (e) {
      error = String(e);
    }
    marking = "";
    void focusOn(path);
  }

  // ---- where to look, and the base branches ----

  async function addRoot() {
    const root = newRoot.trim();
    if (!root) return;
    const exists = await folderExists(root);
    if (settings.workRoots.includes(root)) rootError = `이미 찾고 있는 폴더입니다: ${root}`;
    else if (!exists) rootError = `폴더가 없습니다: ${root}`;
    else {
      rootError = "";
      newRoot = "";
      removed = ""; // Enter is no click
      setWorkRoots([...settings.workRoots, root]);
      void read();
    }
  }

  function dropRoot(root: string) {
    setWorkRoots(settings.workRoots.filter((r) => r !== root));
    void read();
  }

  function pickBase(repo: WorkRepo, base: string) {
    repo.base = base;
    setWorkBase(repo.path, base);
    void read();
  }

  // ---- removing one ----

  async function ask(tree: WorkTree, repo: string) {
    question = { tree, repo, contents: null, looking: false, agreed: false, working: null, error: "" };
    void look(question);
    await tick();
    cancelButton?.focus(); // never on 지우기: one Enter too many must not remove anything
  }

  /** What is in the folder now; nobody has agreed to that yet. */
  async function look(q: Question) {
    q.looking = true;
    q.agreed = false;
    try {
      contents[q.tree.path] = q.contents = await worktreeContents(q.tree.path);
    } catch (e) {
      q.contents = null;
      contents[q.tree.path] = String(e);
      q.error ||= String(e);
    }
    q.looking = false;
  }

  function leave(q: Question) {
    question = null;
    void focusOn(q.tree.path);
  }

  async function remove(q: Question, { freed, lost }: WorkTreeContents) {
    q.working = "remove";
    q.error = "";
    sheet?.focus(); // off the button, which is off now
    try {
      await worktreeRemove(q.tree.path, repoOf(q.tree)?.base ?? null, lost);
    } catch (e) {
      return refused(q, e);
    }
    trees = (trees ?? []).filter((t) => t.path !== q.tree.path);
    removed = `${q.repo}의 ${q.tree.name} 폴더를 지웠습니다. ${sizeText(freed)}가 비었습니다.`;
    leave(q);
    void read();
  }

  async function keep(q: Question) {
    q.working = "keep";
    q.error = "";
    try {
      await worktreeKeep(q.tree.path, true);
    } catch (e) {
      return refused(q, e);
    }
    Object.assign(q.tree, { verdict: "keep", why: { kind: "locked", ours: true, reason: "" } });
    leave(q);
    void read();
  }

  /** Say why, and look again: at what is in it, and whether it may still go. */
  async function refused(q: Question, e: unknown) {
    q.working = null;
    q.error = String(e);
    void look(q);
    void read().then(() => (q.tree = trees?.find((t) => t.path === q.tree.path) ?? q.tree));
    await tick();
    cancelButton?.focus();
  }

  // ---- keys ----

  /** Those of the card on top. None may reach a shortcut or a terminal behind. */
  function onKey(e: KeyboardEvent) {
    e.stopPropagation();
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape") {
      if (!question) close();
      else if (!question.working) leave(question);
    } else if (e.code === "Tab") {
      // Round and round in here, not on to what is behind. (With Shift its
      // `key` is "Unidentified" in WebKitGTK.)
      e.preventDefault();
      const stops = [...(sheet ?? card)!.querySelectorAll<HTMLElement>("button:enabled, input:enabled")];
      const at = stops.indexOf(document.activeElement as HTMLElement);
      const next = e.shiftKey ? (at < 1 ? stops.length - 1 : at - 1) : (at + 1) % stops.length;
      stops[next]?.focus({ focusVisible: true }); // also after a click
    } else if (e.key === "Enter" && e.repeat) {
      e.preventDefault(); // held down, it would open the question and cancel it over and over
    }
  }
</script>

<svelte:window
  onkeydowncapture={(e) => {
    // What had the keyboard is gone (a row, a menu), so the key would go to the
    // page behind.
    if (closeConfirm.open || (sheet ?? card)?.contains(document.activeElement)) return;
    e.preventDefault();
    onKey(e);
  }}
/>

<div
  class="backdrop"
  role="presentation"
  onpointerdown={(e) => {
    if (e.target === e.currentTarget) close();
  }}
>
  <div
    class="card"
    bind:this={card}
    role="dialog"
    aria-modal="true"
    aria-labelledby="wt-title"
    tabindex="-1"
    inert={question !== null}
    onkeydown={onKey}
    onclickcapture={() => (removed = "")}
  >
    <header>
      <h2 id="wt-title">작업 폴더{trees?.length ? ` ${trees.length}개` : ""}</h2>
      <span class="dim">git worktree로 만든 폴더</span>
      <button
        aria-expanded={setup}
        onclick={() => {
          setup = !setup;
          if (setup) body?.scrollTo(0, 0);
        }}>찾아볼 곳과 기준 브랜치 {setup ? "▴" : "▾"}</button
      >
      <button
        class="again"
        onclick={() => {
          if (!reading) void read();
        }}>{reading ? "찾는 중…" : "새로 고침"}</button
      >
    </header>

    <div class="body" class:setup bind:this={body}>
      {#if setup}
        <section>
          <h3>찾아볼 곳</h3>
          {#each settings.workRoots as root (root)}
            <div class="line">
              <span class="name">{root}</span>
              <button disabled={root === "~" && settings.workRoots.length === 1} onclick={() => dropRoot(root)}>빼기</button>
            </div>
          {/each}
          <div class="line">
            <input
              bind:value={newRoot}
              aria-label="찾아볼 곳"
              placeholder="더할 폴더 (예: ~/work)"
              spellcheck="false"
              onkeydown={(e) => {
                if (e.key === "Enter" && !e.isComposing) void addRoot();
              }}
            />
            <button disabled={!newRoot.trim()} onclick={() => void addRoot()}>더하기</button>
          </div>
          {#if rootError}<p class="error" role="alert">{rootError}</p>{/if}
          {#if repos.length}
            <h3>기준 브랜치</h3>
            <p>
              일이 끝나면 합치는 브랜치입니다. 커밋이 모두 여기에 있으면 지워도 되는 폴더로 봅니다. 고르기 전에는 본체 폴더가 지금
              쓰는 브랜치로 짐작합니다.
            </p>
            {#each repos as repo (repo.path)}
              <div class="line">
                <span class="name" title={repo.path}>{repo.name}</span>
                <!-- A guess is no value yet, so that it can be picked too. -->
                <Dropdown
                  value={guessed(repo) ? "" : (repo.base ?? "")}
                  options={repo.branches.map((b) => ({ value: b, label: branchName(b) }))}
                  placeholder={repo.base ? `${branchName(repo.base)} (짐작)` : "고르기"}
                  disabled={!repo.branches.length}
                  title={repo.base ? branchName(repo.base) : ""}
                  onchange={(base) => pickBase(repo, base)}
                />
              </div>
            {/each}
          {/if}
        </section>
      {/if}

      {#if groups.length}
        <table>
          <thead>
            <tr><th class="folder">폴더</th><th>이유</th><th class="day">마지막 변경</th><th class="size">비는 크기</th><th class="act"></th></tr>
          </thead>
          {#each groups as group (group.verdict)}
            <tbody>
              <tr class="group">
                <th colspan="5">{group.title} <span class="dim">{group.trees.length}</span><span class="dim about">{group.about}</span></th>
              </tr>
              {#each group.trees as tree (tree.path)}
                {@const inside = contents[tree.path]}
                {@const repo = repoOf(tree)?.name ?? ""}
                {@const why = whyText(tree)}
                {@const more = moreText(tree, inside)}
                <tr bind:this={rows[tree.path]}>
                  <td title={`${tree.path}\n${tree.branch ? `브랜치 ${tree.branch}` : "브랜치 없음"}`}
                    ><b>{tree.name}</b> <span class="dim">{repo}</span></td
                  >
                  <td>
                    <span
                      class="why"
                      class:good={tree.verdict !== "keep"}
                      class:warn={["changes", "left", "commits", "unknown"].includes(tree.why.kind)}
                      title={whyTitle(tree.why) ?? why}>{why}</span
                    >
                    {#if more}<span class="why warn">{more}</span>{/if}
                  </td>
                  <td>{dayText(tree.changed_ms)}</td>
                  <td>
                    {#if typeof inside === "object"}{sizeText(inside.freed)}{:else if !inside}<span class="dim">재는 중</span>{/if}
                  </td>
                  <td>
                    {#if tree.verdict !== "keep"}
                      {@const free = tree.verdict === "free" && typeof inside !== "string"}
                      <button class:danger={free} onclick={() => void ask(tree, repo)}>{free ? "지우기" : "확인"}</button>
                    {:else}
                      <button onclick={() => void open(tree, repo)}>열기</button>
                      {#if tree.why.kind !== "locked"}
                        <button disabled={marking === tree.path} onclick={() => void mark(tree, true)}>늘 남겨 두기</button>
                      {:else if tree.why.ours}
                        <button disabled={marking === tree.path} onclick={() => void mark(tree, false)}>풀기</button>
                      {/if}
                    {/if}
                  </td>
                </tr>
              {/each}
            </tbody>
          {/each}
        </table>
      {:else if trees}
        <p class="empty">
          git worktree로 만든 폴더가 없습니다.<br />찾아본 곳: {settings.workRoots.join(", ")} (다섯 단계 아래까지). 다른 곳에 있으면
          위에서 더해 주세요.
        </p>
      {:else if reading}
        <p class="empty">작업 폴더를 찾는 중…</p>
      {/if}
    </div>
    {#if error}<p class="error" role="alert">{error}</p>{/if}

    <footer>
      <div class="notes">
        {#if removed}<p class="good" role="status">{removed}</p>{/if}
        {#if guesses}
          <p class="dim">기준 브랜치 {guesses}개는 짐작한 것입니다. 위의 '찾아볼 곳과 기준 브랜치'에서 골라 주세요.</p>
        {/if}
        {#if groups.length}
          <p class="dim">기준 브랜치와 서버에 있는지는 마지막으로 git fetch 한 때의 기록으로 봅니다.</p>
        {/if}
      </div>
      <button onclick={close}>닫기</button>
    </footer>
  </div>
</div>

{#if question}
  {@const q = question}
  {@const inside = q.contents}
  {@const off = q.looking || q.working !== null || q.tree.verdict === "keep"}
  <div
    class="backdrop"
    role="presentation"
    onpointerdown={(e) => {
      if (e.target === e.currentTarget && !q.working) leave(q);
    }}
  >
    <div
      class="card ask"
      bind:this={sheet}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="wt-ask"
      tabindex="-1"
      onkeydown={onKey}
    >
      <h2 id="wt-ask">{q.repo}의 {q.tree.name} 폴더를 지울까요?</h2>
      <p class="dim">{q.tree.path}</p>
      <section>
        <h3 class="good">그대로 남는 것</h3>
        <p>커밋, {q.tree.branch ? `브랜치 ${q.tree.branch}, ` : ""}Claude 대화 기록</p>
      </section>
      {#if inside}
        {#if inside.rebuilt.length}
          <section>
            <h3 class="dim">다시 만들면 되는 것</h3>
            <p>{rebuiltText(inside.rebuilt)}</p>
          </section>
        {/if}
        {#if inside.lost.length}
          <section class="lost">
            <h3 class="bad">git에 없어 확인이 필요한 것</h3>
            <ul>
              <!-- No key: names that are no UTF-8 can come out the same. -->
              {#each bySize(inside.lost) as file}
                <li>
                  <span class="name">{looseName(file)}<span class="dim">, {looseText(file)}</span></span>
                  {#if file.bytes}<span>{sizeText(file.bytes)}</span>{/if}
                </li>
              {/each}
            </ul>
          </section>
          <section>
            <label class:off
              ><input type="checkbox" bind:checked={q.agreed} disabled={off} /> 지우면 되살릴 수 없습니다. 이 파일들을 지워도 됩니다</label
            >
          </section>
        {:else}
          <section><p>{inside.rebuilt.length ? "그 밖에 " : ""}git에 없는 파일은 없습니다.</p></section>
        {/if}
      {:else if q.looking}
        <section><p>폴더 안을 살펴보는 중…</p></section>
      {/if}
      {#if q.error}<p class="error" role="alert">{q.error}</p>{/if}
      <footer>
        <button disabled={q.working !== null} onclick={() => void open(q.tree, q.repo)}>열기</button>
        <button disabled={q.working !== null} onclick={() => void keep(q)}>늘 남겨 두기</button>
        <button bind:this={cancelButton} disabled={q.working !== null} onclick={() => leave(q)}>취소</button>
        <button
          class="danger"
          class:working={q.working === "remove"}
          disabled={!inside || off || (inside.lost.length > 0 && !q.agreed)}
          onclick={() => inside && void remove(q, inside)}>{q.working === "remove" ? "지우는 중…" : "지우기"}</button
        >
      </footer>
    </div>
  </div>
{/if}

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 10000;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
    background: color-mix(in srgb, #000 45%, transparent);
  }
  .card {
    /* As text, the pure ones are too faint on many themes, the light ones most. */
    --good: color-mix(in srgb, var(--green) 40%, var(--text));
    --warn: color-mix(in srgb, var(--yellow) 40%, var(--text));
    --bad: color-mix(in srgb, var(--red) 60%, var(--text));
    display: flex;
    flex-direction: column;
    width: min(960px, 100%);
    max-height: 100%;
    padding: 18px 22px 16px;
    font-size: 0.85rem;
    line-height: 1.55;
    color: var(--text);
    background: var(--surface-2);
    border: 1px solid var(--border-2);
    border-radius: 12px;
    box-shadow: 0 18px 48px rgba(0, 0, 0, 0.45);
    outline: none;
  }
  .ask {
    width: min(520px, 100%);
    overflow-y: auto;
  }
  .good {
    color: var(--good);
  }
  .warn {
    color: var(--warn);
  }
  .bad {
    color: var(--bad);
  }
  .dim {
    font-weight: 400;
    color: var(--text-2);
  }
  header,
  footer {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  header {
    margin-bottom: 10px;
  }
  footer {
    margin-top: 14px;
  }
  h2 {
    font-size: 1rem;
    overflow-wrap: anywhere;
  }
  header .dim,
  .notes,
  .ask footer button:nth-child(2) {
    margin-right: auto;
  }
  button {
    flex-shrink: 0;
    padding: 3px 11px;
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
  button:disabled,
  .off {
    opacity: 0.5;
    cursor: default;
  }
  button.danger {
    color: var(--bad);
    border-color: color-mix(in srgb, var(--red) 50%, transparent);
  }
  button.danger:hover:not(:disabled) {
    color: var(--bg);
    background: var(--red);
  }
  button:focus-visible,
  .ask button:focus,
  input:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--accent) 70%, var(--text));
    outline-offset: 1px;
  }
  .again {
    min-width: 6.5em;
  }

  .body {
    flex: 1;
    min-height: 0;
    /* The scrollbar goes in the card's margin, not over the buttons. */
    margin-right: -14px;
    padding-right: 14px;
    overflow-y: auto;
  }
  /* Room for a menu of branches, which the scrolling would cut off. */
  .body.setup {
    min-height: min(30em, 60vh);
  }
  .line :global(.dd-menu) {
    max-height: 18em;
  }
  .line :global(.dd-btn) {
    max-width: 24em;
  }
  .body section {
    padding: 4px 0 14px;
  }
  .body h3 {
    margin: 8px 0 2px;
    font-size: 0.8rem;
    color: var(--text-2);
  }
  .line {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 3px 0;
  }
  .name {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .line .name {
    flex: 0 1 20em;
  }
  .line input {
    flex: 0 1 20em;
    min-width: 0;
    padding: 4px 9px;
    font: inherit;
    color: var(--text);
    background: var(--bg);
    border: 1px solid var(--border-2);
    border-radius: 6px;
  }
  .line input::placeholder {
    color: var(--text-2);
  }

  table {
    width: 100%;
    table-layout: fixed;
    border-collapse: collapse;
  }
  th {
    text-align: left;
  }
  thead th {
    position: sticky;
    top: 0;
    z-index: 1;
    padding: 4px 10px 6px 0;
    font-size: 0.76rem;
    color: var(--text-2);
    background: var(--surface-2);
  }
  .folder {
    width: 30%;
  }
  .day {
    width: 6.9em;
  }
  .size {
    width: 5.4em;
  }
  .act {
    width: 12em;
  }
  .group th {
    padding: 12px 0 5px;
    border-bottom: 1px solid var(--border-2);
  }
  .about {
    margin-left: 16px;
    font-size: 0.78rem;
  }
  td {
    padding: 5px 10px 5px 0;
    vertical-align: baseline;
    overflow-wrap: anywhere;
    border-bottom: 1px solid var(--border);
  }
  td:last-child {
    padding-right: 0;
    white-space: nowrap;
  }
  td button + button {
    margin-left: 3px;
  }
  .why {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    overflow: hidden;
  }
  .empty {
    padding: 40px 0;
    text-align: center;
  }
  .error {
    margin-top: 10px;
    padding: 7px 10px;
    color: var(--bad);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    border: 1px solid color-mix(in srgb, var(--red) 50%, transparent);
    border-radius: 6px;
    user-select: text;
  }

  .ask section {
    margin-top: 10px;
    padding-top: 8px;
    border-top: 1px solid var(--border);
  }
  .ask h3 {
    font-size: inherit;
  }
  .ask h3.dim {
    font-weight: 700;
  }
  .ask p {
    overflow-wrap: anywhere;
  }
  /* In a low window this gives way first, down to one line, and the rest stays
     in sight. */
  .ask .lost {
    display: flex;
    flex-direction: column;
    min-height: 4em;
  }
  ul {
    max-height: 15.5em;
    margin-right: -14px;
    padding-right: 14px;
    overflow-y: auto;
    list-style: none;
  }
  li {
    display: flex;
    justify-content: space-between;
    gap: 14px;
    padding: 1px 0;
  }
  /* WebKitGTK's own is a bare white square on a dark theme. */
  .ask input {
    appearance: none;
    width: 14px;
    height: 14px;
    margin-right: 5px;
    vertical-align: -2px;
    border: 1px solid var(--text-2);
    border-radius: 3px;
  }
  .ask input:checked {
    background: var(--accent);
    border-color: var(--accent);
  }
  .ask input:checked::after {
    content: "";
    display: block;
    width: 4px;
    height: 8px;
    margin: 0 auto;
    border: solid var(--bg);
    border-width: 0 2px 2px 0;
    transform: rotate(45deg);
  }
  .ask .working {
    opacity: 1;
  }
</style>
