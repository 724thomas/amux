// The Claude accounts registered in amux, as the settings dialog, the account
// menus and the sidebar show them. Which one a pane is on is the engine's
// (`PaneInfo.claude_account`); moving a pane is `switchAccount` in
// chat/chat.svelte.ts.
import {
  accountsState,
  accountsUsage,
  type AccountId,
  type AccountsState,
  type ClaudeAccount,
} from "./ipc";

export const accounts = $state<AccountsState & { dialog: boolean }>({
  supported: false,
  accounts: [],
  default: null,
  approved: [],
  /** The accounts dialog (⚙ 설정 > Claude 계정) is open. */
  dialog: false,
});

/** What the colours of `COLORS` (crates/amux-core/src/accounts.rs) look like, in
 *  the same order. One set for all themes: measured on every sidebar, light and
 *  dark. */
export const ACCOUNT_COLORS = [
  { key: "aqua", label: "청록", css: "#00a888" },
  { key: "orange", label: "주황", css: "#e76624" },
  { key: "violet", label: "보라", css: "#9887ef" },
  { key: "magenta", label: "분홍", css: "#e24d8b" },
  { key: "yellow", label: "노랑", css: "#d28e05" },
  { key: "green", label: "초록", css: "#0aac23" },
  { key: "red", label: "빨강", css: "#eb6263" },
  { key: "blue", label: "파랑", css: "#338ced" },
];

export function colorCss(key: string | undefined): string {
  return ACCOUNT_COLORS.find((c) => c.key === key)?.css ?? "var(--muted)";
}

/** The colour of the dot that stands for an account. */
export function accountColor(id: AccountId | undefined): string {
  return colorCss(accountOf(id)?.color);
}

/** The colour a new account is offered: the first nobody has. */
export function freeColor(): string {
  const free = ACCOUNT_COLORS.find((c) => !accounts.accounts.some((a) => a.color === c.key));
  return (free ?? ACCOUNT_COLORS[0]).key;
}

/** Every accounts command answers with the whole list. */
export function takeAccounts(state: AccountsState) {
  Object.assign(accounts, state);
}

/** Read the list again (files only, no `claude` is started). */
export async function loadAccounts() {
  try {
    takeAccounts(await accountsState());
  } catch (e) {
    console.warn("claude accounts:", e); // the last list stays on screen
    accounts.supported = true; // there is one, and the dialog says what is wrong with it
  }
}

/** The list with fresh usage numbers, for a menu being looked at. */
export async function refreshAccountUsage() {
  try {
    takeAccounts(await accountsUsage());
  } catch (e) {
    console.warn("claude accounts:", e);
  }
}

/** Outside the settings, accounts show only once there is more than one. */
export function severalAccounts(): boolean {
  return accounts.accounts.length > 1;
}

export function accountOf(id: AccountId | undefined): ClaudeAccount | undefined {
  return accounts.accounts.find((a) => a.id === (id ?? null));
}

export function accountName(id: AccountId | undefined): string {
  return accountOf(id)?.name ?? "지워진 계정";
}

/** The accounts a pane on `current` can go to: signed in, and not just another
 *  entry for a login already in the list. */
export function otherAccounts(current: AccountId): ClaudeAccount[] {
  return accounts.accounts.filter((a) => a.id !== current && (a.id === null || a.login) && !a.same_as);
}

/** `from>to` as the backend writes it down. */
export function agreedToMove(from: AccountId, to: AccountId): boolean {
  return accounts.approved.includes(`${from ?? "main"}>${to ?? "main"}`);
}
