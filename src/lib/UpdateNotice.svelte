<!-- The version box on the empty start screen: this build against GitHub
     `main`, and what to do when there is something newer (ask Claude). -->
<script lang="ts">
  import { openUrl } from "@tauri-apps/plugin-opener";
  import { writeText } from "@tauri-apps/plugin-clipboard-manager";
  import { REPO_URL, build, update } from "./update.svelte";

  let copied = $state(false);
  async function copyUrl() {
    try {
      await writeText(REPO_URL);
      copied = true;
      setTimeout(() => (copied = false), 1500);
    } catch {
      // Nothing to do: the address stays on screen to select by hand.
    }
  }

  const short = (sha: string | null) => (sha ? sha.slice(0, 7) : null);
  function day(iso: string | null): string | null {
    if (!iso) return null;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return null;
    const sameYear = d.getFullYear() === new Date().getFullYear();
    return d.toLocaleDateString("ko-KR", sameYear ? { month: "long", day: "numeric" } : { year: "numeric", month: "long", day: "numeric" });
  }
  /** "0.5.0 (32334c4, 12월 8일)" */
  function label(version: string | null, sha: string | null, iso: string | null, extra?: string): string {
    const bits = [short(sha), day(iso), extra].filter(Boolean);
    return `${version ?? "?"}${bits.length ? ` (${bits.join(", ")})` : ""}`;
  }

  const current = $derived(label(build.version, build.commit, build.date, build.dirty ? "커밋 안 된 수정 포함" : undefined));
  const info = $derived(update.info);
  const latest = $derived(info ? label(info.latest_version, info.latest_commit, info.latest_date) : null);
  const behind = $derived(info?.new_commits ?? null);
  const hasUpdate = $derived(behind !== null && behind > 0);
</script>

<div class="update" class:has-update={hasUpdate}>
  <h3>amux 버전</h3>
  <dl>
    <dt>현재 버전</dt>
    <dd>{current}</dd>
    <dt>최신 버전</dt>
    <dd>
      {#if update.state === "done" && latest}
        {latest} <span class="where">GitHub main</span>
      {:else if update.state === "error"}
        확인하지 못했습니다
      {:else}
        확인하는 중...
      {/if}
    </dd>
  </dl>

  {#if update.state === "error"}
    <p class="note">인터넷 연결을 확인하세요. ({update.error})</p>
  {:else if update.state === "done" && info}
    {#if !build.commit}
      <p class="note">이 빌드에는 커밋 정보가 없어 최신 버전과 비교하지 못했습니다.</p>
    {:else if behind === null}
      <p class="note">이 빌드의 커밋이 GitHub 에 없어(올리지 않은 작업으로 빌드) 비교하지 못했습니다.</p>
    {:else if hasUpdate}
      <p class="headline">새 변경 {behind}개가 있습니다.</p>
      {#if info.titles.length}
        <ul>
          {#each info.titles as title, i (i)}
            <li>{title}</li>
          {/each}
        </ul>
        {#if behind > info.titles.length}
          <p class="more">외 {behind - info.titles.length}개</p>
        {/if}
      {/if}
      <p class="ask">업데이트하려면 Claude 에게 <strong>"amux 업데이트해 줘"</strong> 라고 말하세요.</p>
    {:else if (info.local_only ?? 0) > 0}
      <p class="note">GitHub main 의 변경은 모두 들어 있고, 아직 올리지 않은 커밋 {info.local_only}개가 더 있습니다.</p>
    {:else}
      <p class="ok">최신 버전입니다.</p>
    {/if}
  {/if}

  <div class="repo">
    <span class="repo-label">저장소</span>
    <!-- Selectable (the app is user-select: none), a click opens the browser. -->
    <a class="repo-url" href={REPO_URL} onclick={(e) => { e.preventDefault(); void openUrl(REPO_URL); }}>{REPO_URL}</a>
    <button class="repo-copy" onclick={() => void copyUrl()}>{copied ? "복사됨" : "복사"}</button>
  </div>
</div>

<style>
  .update {
    width: min(520px, 100%);
    padding: 16px 20px 14px;
    background: var(--surface-3);
    border: 1px solid var(--border);
    border-radius: 12px;
    font-size: 0.82rem;
    color: var(--text);
  }
  .update.has-update {
    border-color: var(--accent);
  }
  h3 {
    margin: 0 0 8px;
    font-size: 0.9rem;
  }
  dl {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 4px 14px;
    margin: 0 0 8px;
  }
  dt {
    color: var(--muted);
  }
  dd {
    margin: 0;
    font-family: ui-monospace, monospace;
  }
  .where {
    margin-left: 6px;
    font-family: inherit;
    font-size: 0.72rem;
    color: var(--muted);
  }
  .headline {
    margin: 6px 0 4px;
    font-weight: 700;
    color: var(--accent);
  }
  ul {
    margin: 0 0 4px;
    padding-left: 18px;
    line-height: 1.55;
    color: var(--muted);
  }
  .more,
  .note {
    margin: 4px 0;
    color: var(--muted);
    line-height: 1.55;
  }
  .ask {
    margin: 10px 0 0;
    line-height: 1.55;
  }
  .ok {
    margin: 4px 0 0;
    color: var(--muted);
  }
  .repo {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 12px;
    padding-top: 10px;
    border-top: 1px solid var(--border);
  }
  .repo-label {
    color: var(--muted);
  }
  .repo-url {
    font-family: ui-monospace, monospace;
    color: var(--accent);
    text-decoration: none;
    user-select: text;
    cursor: pointer;
  }
  .repo-url:hover {
    text-decoration: underline;
  }
  .repo-copy {
    margin-left: auto;
    padding: 2px 10px;
    font: inherit;
    font-size: 0.74rem;
    color: var(--muted);
    background: transparent;
    border: 1px solid var(--border);
    border-radius: 6px;
    cursor: pointer;
  }
  .repo-copy:hover {
    color: var(--text);
  }
</style>
