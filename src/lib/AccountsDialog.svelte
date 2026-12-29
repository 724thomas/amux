<script lang="ts" module>
  /** The tab each account was last signed in from; older ones are not watched. */
  const watched = new Map<string, string>();
</script>

<script lang="ts">
  // ⚙ 설정 > "Claude 계정": the accounts registered in amux. Adding one opens a
  // tab with `claude auth login` typed in it. The person signs in there, in the
  // browser Claude Code opens; this only watches for it to be done.
  //
  // An account goes by a nickname and a colour. The email it is signed in with
  // is shown here, to tell which is which, and not in the sidebar or the menus.
  import { onMount } from "svelte";
  import {
    ACCOUNT_COLORS,
    accountColor,
    accountOf,
    accounts,
    colorCss,
    freeColor,
    loadAccounts,
    refreshAccountUsage,
    severalAccounts,
    takeAccounts,
  } from "./accounts.svelte";
  import { notePane } from "./chat/chat.svelte";
  import Dropdown from "./chat/Dropdown.svelte";
  import { limitsText } from "./chat/meter";
  import Dot from "./Dot.svelte";
  import {
    accountsAdd,
    accountsCheck,
    accountsLogin,
    accountsRemove,
    accountsRename,
    accountsSetColor,
    accountsSetDefault,
    accountsState,
    type AccountsState,
    type ClaudeAccount,
  } from "./ipc";
  import { activePane, app, askClose, clock, focusTerm, paneInfo } from "./state.svelte";

  const MAIN = "main";

  let card = $state<HTMLDivElement>();
  let newName = $state("");
  let pickedColor = $state<string | null>(null);
  const newColor = $derived(pickedColor ?? freeColor());
  let error = $state("");
  /** Asking Claude Code who each account is signed in as. */
  let checking = $state(true);
  let busy = $state(false);

  onMount(() => {
    card?.focus();
    void check();
  });

  function close() {
    // A nickname still being typed is taken as it is (Esc has put it back).
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    accounts.dialog = false;
    setTimeout(() => focusTerm(activePane()), 0);
  }

  /** Run one accounts command and take the list it answers with. */
  async function run(command: Promise<AccountsState>) {
    try {
      takeAccounts(await command);
      return true;
    } catch (e) {
      error = String(e);
      return false;
    }
  }

  // A login may have run out, or been changed in a terminal, since last time.
  async function check() {
    await run(accountsState());
    for (const { id } of [...accounts.accounts]) await run(accountsCheck(id));
    checking = false;
    if (severalAccounts()) await refreshAccountUsage();
  }

  async function add() {
    const name = newName.trim();
    if (!name || busy) return;
    busy = true;
    error = "";
    try {
      const id = await accountsAdd(name, newColor);
      // It is in the list from here on, even if its tab should not open:
      // adding it once more would make a second one.
      newName = "";
      pickedColor = null;
      await loadAccounts();
      await signIn(id);
    } catch (e) {
      error = String(e);
    } finally {
      busy = false;
    }
  }

  /** Open the tab, then wait for the person to come back from the browser. */
  async function signIn(id: string) {
    const pane = await accountsLogin(id, app.snapshot?.active_workspace ?? null);
    accounts.dialog = false;
    void watchSignIn(id, pane);
  }

  const whoIs = (id: string) => JSON.stringify([accountOf(id)?.login?.email, accountOf(id)?.login?.org]);

  /** Say so in the tab once somebody else is signed in than before. Goes on
   *  after a login that was there already, which is what a first try often ends
   *  on. Until the tab is closed, or for an hour: each look starts a `claude`,
   *  so they get rare after ten minutes. */
  async function watchSignIn(id: string, pane: string) {
    watched.set(id, pane);
    let before = whoIs(id);
    for (let i = 0, open = true; open && i < 400 && watched.get(id) === pane; i++) {
      await new Promise((r) => setTimeout(r, i < 300 ? 2000 : 30_000));
      // A tab closed right after the login still gets its last look.
      open = paneInfo(pane) !== null;
      try {
        takeAccounts(await accountsCheck(id));
      } catch {
        // No answer this time; the next look will do.
      }
      const account = accountOf(id);
      if (!account) return; // removed
      if (whoIs(id) === before) continue;
      before = whoIs(id);
      if (!account.login) continue;
      if (!account.same_as) {
        notePane(pane, `'${account.name}' 계정에 로그인했습니다 (${describe(account)}). 이 탭은 닫아도 됩니다.`, "info", 12000);
        void refreshAccountUsage();
        return;
      }
      i = 0;
      notePane(
        pane,
        `'${account.same_as}' 와 같은 계정(${account.login.email})으로 로그인했습니다. 브라우저에서 다른 계정으로 바꾼 뒤, 이 탭에서 위쪽 화살표로 같은 명령을 불러 다시 실행해 주세요.`,
        "error",
        300_000,
      );
    }
  }

  async function remove(account: ClaudeAccount) {
    error = "";
    const sure = await askClose(
      `'${account.name}' 계정을 지울까요?`,
      "이 컴퓨터에서 그 계정을 로그아웃하고 목록에서 지웁니다. 지난 대화, 설정, 스킬은 그대로 남습니다.",
    );
    // The question handed the keyboard to the terminal behind on its way out.
    setTimeout(() => card?.focus(), 0);
    if (!sure || !account.id) return;
    busy = true;
    const removed = accountsRemove(account.id).then(([state, revoked]) => {
      if (!revoked) {
        error = `'${account.name}' 계정을 이 컴퓨터에서 지웠습니다. 다만 Anthropic 에서도 로그아웃됐는지 확인하지 못했습니다. https://claude.ai/settings/claude-code 에서 확인할 수 있습니다.`;
      }
      return state;
    });
    await run(removed);
    busy = false;
  }

  function rename(account: ClaudeAccount, field: HTMLInputElement) {
    const name = field.value.trim();
    if (name && name !== account.name) void run(accountsRename(account.id, name));
    else field.value = account.name;
  }

  function describe(account: ClaudeAccount): string {
    return [account.login?.email, account.login?.plan].filter(Boolean).join(", ");
  }
</script>

{#snippet colors(chosen: string, pick: (key: string) => void)}
  <div class="ac-colors" role="group" aria-label="색">
    {#each ACCOUNT_COLORS as color (color.key)}
      <button
        type="button"
        class:on={color.key === chosen}
        style="--color: {color.css}"
        title={color.label}
        aria-label={color.label}
        aria-pressed={color.key === chosen}
        onclick={() => pick(color.key)}
      ></button>
    {/each}
  </div>
{/snippet}

<div
  class="ac-backdrop"
  role="presentation"
  onpointerdown={(e) => {
    if (e.target === e.currentTarget) close();
  }}
>
  <div
    class="ac-card"
    bind:this={card}
    role="dialog"
    aria-modal="true"
    aria-labelledby="ac-title"
    tabindex="-1"
    onkeydown={(e) => {
      // Its keys stay here: none may reach a shortcut or a terminal behind.
      e.stopPropagation();
      if (e.key === "Escape" && !e.isComposing) close();
    }}
  >
    <h2 id="ac-title">Claude 계정</h2>
    <p>
      계정을 등록해 두면 칸(pane)마다 다른 계정으로 Claude 를 쓸 수 있습니다. 계정은 닉네임과 색으로 구분합니다. 왼쪽
      탭 이름 앞에 그 색 동그라미가 붙고, 바꿀 때는 채팅 머리줄이나 터미널 위 도구 막대의 계정 메뉴를 누릅니다. 지난
      대화, 설정, 스킬, 훅, 기억은 모든 계정이 함께 쓰고, 로그인과 사용 한도만 따로입니다.
    </p>

    <ul>
      {#each accounts.accounts as account (account.id ?? MAIN)}
        {@const used = limitsText(account.usage, Math.floor(clock.now / 1000))}
        <li>
          <div class="ac-id">
            <label class="ac-name">
              <Dot color={accountColor(account.id)} />
              <input
                aria-label="닉네임"
                title="눌러서 닉네임 바꾸기"
                value={account.name}
                maxlength="30"
                spellcheck="false"
                onblur={(e) => rename(account, e.currentTarget)}
                onkeydown={(e) => {
                  if (e.isComposing) return;
                  if (e.key === "Enter") e.currentTarget.blur();
                  else if (e.key === "Escape") e.currentTarget.value = account.name;
                }}
              />
            </label>
            {@render colors(account.color, (color) => void run(accountsSetColor(account.id, color)))}
          </div>
          <div class="ac-info">
            {#if account.login}
              <span class="ac-who">{describe(account)}</span>
              <span class="ac-dim">
                {account.same_as ? `'${account.same_as}' 와 같은 계정이라 바꿔도 달라지지 않습니다` : used || "사용량 확인 전"}
              </span>
            {:else}
              <span class="ac-who off">{checking ? "로그인 확인 중…" : "로그인 안 됨"}</span>
            {/if}
          </div>
          {#if account.id}
            {@const id = account.id}
            <button onclick={() => void signIn(id).catch((e) => (error = String(e)))}
              >{account.login ? "다시 로그인" : "로그인"}</button
            >
            <button class="danger" disabled={busy} onclick={() => void remove(account)}>지우기</button>
          {:else}
            <span class="ac-dim">원래 쓰던 로그인</span>
          {/if}
        </li>
      {/each}
    </ul>

    <form
      onsubmit={(e) => {
        e.preventDefault();
        void add();
      }}
    >
      <div class="ac-id">
        <label class="ac-name">
          <Dot color={colorCss(newColor)} />
          <input
            aria-label="새 계정 닉네임"
            bind:value={newName}
            placeholder="새 계정 닉네임 (예: 회사)"
            maxlength="30"
            spellcheck="false"
          />
        </label>
        {@render colors(newColor, (color) => (pickedColor = color))}
      </div>
      <button class="primary" disabled={busy || !newName.trim()}>추가하고 로그인</button>
    </form>

    {#if severalAccounts()}
      <div class="ac-default">
        <span>새 워크스페이스가 쓸 계정</span>
        <Dropdown
          value={accounts.default ?? MAIN}
          options={accounts.accounts.map((a) => ({ value: a.id ?? MAIN, label: a.name, dot: accountColor(a.id) }))}
          onchange={(v) => void run(accountsSetDefault(v === MAIN ? null : v))}
        />
        <span class="ac-dim">새 탭과 분할은 보고 있던 칸의 계정을 따릅니다.</span>
      </div>
    {/if}

    {#if error}<p class="ac-error" role="alert">{error}</p>{/if}

    <p class="ac-dim">
      로그인은 새 탭에서 Claude Code 의 로그인(claude auth login)으로 합니다. 추가한 계정의 비밀번호나 토큰은 amux 가
      읽지 않습니다. 브라우저가 이미 다른 계정으로 로그인되어 있으면 승인 화면에서 계정을 바꿔 주세요.
    </p>
    <div class="ac-foot"><button onclick={close}>닫기</button></div>
  </div>
</div>

<style>
  .ac-backdrop {
    position: fixed;
    inset: 0;
    z-index: 10000;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
    background: color-mix(in srgb, #000 45%, transparent);
  }
  .ac-card {
    width: min(680px, 100%);
    max-height: 100%;
    overflow-y: auto;
    padding: 20px 22px 16px;
    font-size: 0.85rem;
    line-height: 1.55;
    color: var(--text);
    background: var(--surface-3);
    border: 1px solid var(--border);
    border-radius: 12px;
    box-shadow: 0 18px 48px rgba(0, 0, 0, 0.45);
    outline: none;
  }
  h2 {
    margin: 0 0 8px;
    font-size: 1rem;
  }
  p {
    margin: 0 0 14px;
  }
  ul {
    margin: 0 0 12px;
    padding: 0;
    list-style: none;
    border-top: 1px solid var(--border);
  }
  li {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 9px 0;
    border-bottom: 1px solid var(--border);
  }
  /* The nickname, and its colours below it. */
  .ac-id {
    flex: 0 0 13em;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .ac-name {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 4px 9px;
    background: var(--surface-2);
    border: 1px solid var(--border-2);
    border-radius: 6px;
    cursor: text;
  }
  .ac-name:focus-within {
    border-color: var(--accent);
  }
  .ac-name input {
    flex: 1;
    min-width: 0;
    padding: 0;
    font: inherit;
    font-weight: 700;
    color: var(--text);
    background: none;
    border: none;
    outline: none;
  }
  .ac-name input::placeholder {
    font-weight: 400;
    color: var(--muted);
  }
  .ac-colors {
    display: flex;
    gap: 2px;
    padding-left: 1px;
  }
  .ac-colors button,
  .ac-colors button:hover:not(:disabled) {
    width: 18px;
    height: 18px;
    padding: 3px;
    background: var(--color) content-box;
    border-radius: 50%;
  }
  .ac-colors button {
    border: 1px solid transparent;
  }
  .ac-colors button:hover {
    border-color: var(--border-2);
  }
  .ac-colors button.on {
    border-color: var(--text);
  }
  .ac-info {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .ac-who {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ac-who.off {
    color: var(--yellow);
  }
  .ac-dim {
    font-size: 0.78rem;
    color: var(--muted);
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
  form {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    margin-bottom: 14px;
  }
  form .ac-id {
    flex: 1;
  }
  .ac-default {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    margin-bottom: 14px;
  }
  .ac-error {
    padding: 7px 10px;
    color: var(--red);
    border: 1px solid color-mix(in srgb, var(--red) 50%, transparent);
    border-radius: 6px;
    user-select: text;
  }
  .ac-foot {
    display: flex;
    justify-content: flex-end;
  }
</style>
