<script lang="ts">
  // Which Claude account a pane is on, and the way to put it on another: in
  // the chat's header, and in the toolbar over a terminal. Not there at all
  // until the person has added an account (⚙ 설정 > Claude 계정).
  import {
    accountColor,
    accountName,
    accounts,
    otherAccounts,
    refreshAccountUsage,
    severalAccounts,
  } from "./accounts.svelte";
  import { switchAccount } from "./chat/chat.svelte";
  import Dropdown from "./chat/Dropdown.svelte";
  import { limitsText } from "./chat/meter";
  import type { AccountId, PaneId } from "./ipc";
  import { clock, paneInfo } from "./state.svelte";

  let { pane }: { pane: PaneId } = $props();

  // Option values; an account id is eight hex digits, so neither can be one.
  const MAIN = "main";
  const MANAGE = "manage";
  const key = (id: AccountId) => id ?? MAIN;

  const current = $derived(paneInfo(pane)?.claude_account ?? null);
  const options = $derived.by(() => {
    const now = Math.floor(clock.now / 1000);
    const others = otherAccounts(current);
    return [
      ...accounts.accounts
        .filter((a) => a.id === current || others.includes(a))
        .map((a) => ({ value: key(a.id), label: a.name, dot: accountColor(a.id), hint: limitsText(a.usage, now) })),
      { value: MANAGE, label: "계정 관리…" },
    ];
  });

  function pick(value: string) {
    if (value === MANAGE) accounts.dialog = true;
    else void switchAccount(pane, value === MAIN ? null : value);
  }
</script>

{#if severalAccounts()}
  <Dropdown
    title="이 칸의 Claude 계정: '{accountName(current)}'. 바꾸면 이 칸만 같은 대화를 그 계정으로 이어 갑니다."
    value={key(current)}
    {options}
    onopen={() => void refreshAccountUsage()}
    onchange={pick}
  />
{/if}
