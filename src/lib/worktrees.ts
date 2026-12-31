// What the work folder list (WorktreesDialog.svelte) says about a folder.
import type { LooseFile, WorkTree, WorkTreeContents, WorkTreeWhy } from "./ipc";
import { dateOf, timeOf } from "./schedule";

/** A branch as people call it: `develop` for `origin/develop`. */
export function branchName(ref: string): string {
  return ref.replace(/^origin\//, "");
}

const changesText = (tree: WorkTree) => `커밋하지 않은 변경 ${tree.changes}개`;
const commitsText = (tree: WorkTree) => `이 컴퓨터에만 있는 커밋 ${tree.commits}개`;

export function whyText(tree: WorkTree): string {
  const { why } = tree;
  switch (why.kind) {
    case "merged":
      return `커밋이 모두 ${branchName(why.base)}에 있음`;
    case "content":
      return `커밋 내용이 모두 ${branchName(why.base)}에 있음`;
    case "pushed":
      return "커밋이 모두 서버에 올라가 있음";
    case "locked":
      if (why.ours) return "늘 남겨 둠";
      return why.reason ? `잠겨 있음: ${why.reason}` : "잠겨 있음";
    case "busy":
      return `${why.what} 하는 중`;
    case "nested":
      return "안에 다른 작업 폴더가 있음";
    case "open":
      return "열린 탭이 있음";
    case "recent":
      return why.minutes < 1 ? "방금 바뀜" : `${why.minutes}분 전에 바뀜`;
    case "changes":
      return changesText(tree);
    case "left":
      return `어느 브랜치에도 없는 커밋 ${why.count}개(${why.tip})`;
    case "commits":
      return commitsText(tree);
    case "unknown":
      return `확인하지 못함: ${why.error}`;
  }
}

/** What the reasons to let one go mean, in full, and what there is to do about commits left behind. */
export function whyTitle(why: WorkTreeWhy): string | undefined {
  switch (why.kind) {
    case "merged":
      return `이 폴더의 커밋이 그대로 ${branchName(why.base)}에 들어 있습니다.`;
    case "content":
      return `커밋은 다르지만 바꾼 내용은 모두 ${branchName(why.base)}에 들어 있습니다. 여러 커밋을 하나로 묶어 합치면 이렇게 됩니다.`;
    case "pushed":
      return "기준 브랜치에는 합쳐지지 않았지만, 커밋이 서버의 다른 브랜치에 모두 있습니다.";
    case "left":
      return `브랜치 없이 커밋하고 다른 곳으로 옮겨 가서, 이 폴더의 기록에만 남은 커밋입니다. 남기려면 이 폴더에서 git branch 새이름 ${why.tip} 로 브랜치를 만드세요. 필요 없으면 터미널에서 git worktree remove 로 지울 수 있습니다.`;
  }
}

/** Under the reason: what would be lost, or the work left that the reason does not
 *  say. `inside` is a text when it cannot go after all, or nobody can tell. */
export function moreText(tree: WorkTree, inside: WorkTreeContents | string | undefined): string {
  const { verdict, why, changes, commits } = tree;
  if (verdict !== "keep") {
    if (typeof inside === "string") return inside;
    if (verdict === "free") return "";
    const bytes = total(inside?.lost ?? []);
    return bytes ? `git에 없는 파일 ${sizeText(bytes)}` : "git에 없는 파일이 있음";
  }
  const left = [];
  if (changes && why.kind !== "changes") left.push(changesText(tree));
  if (commits && why.kind !== "commits") left.push(commitsText(tree));
  return left.join(", ");
}

/** `12-29`; today with the time, another year's with the year. */
export function dayText(ms: number): string {
  const [then, now] = [new Date(ms), new Date(Date.now())];
  if (then.toDateString() === now.toDateString()) return `${dateOf(ms)} ${timeOf(ms)}`;
  return then.getFullYear() === now.getFullYear() ? dateOf(ms) : `${then.getFullYear()}-${dateOf(ms)}`;
}

/** `27.6GB`, `358MB`, `12KB`. */
export function sizeText(bytes: number): string {
  const kb = bytes / 1024;
  if (kb <= 1023) return `${Math.ceil(kb)}KB`;
  const mb = Math.round(kb / 1024);
  return mb < 1024 ? `${mb}MB` : `${(kb / 1024 / 1024).toFixed(1)}GB`;
}

const total = (files: LooseFile[]) => files.reduce((sum, f) => sum + f.bytes, 0);

export function bySize(files: LooseFile[]): LooseFile[] {
  return [...files].sort((a, b) => b.bytes - a.bytes);
}

export function looseName(file: LooseFile): string {
  return file.path.replace(/\/$/, "");
}

/** `파일 9,007개, 12-29 수정`; of a single file only when. */
export function looseText(file: LooseFile): string {
  const count = file.files === 1 ? "" : `파일 ${file.files.toLocaleString("ko")}개, `;
  return `${count}${dayText(file.changed_ms)} 수정`;
}

/** The five biggest and the rest as one, all of one name together:
 *  `target/debug 22.7GB, __pycache__ 90개 6MB, 그 밖에 3개 12MB`. */
export function rebuiltText(files: LooseFile[]): string {
  const named = new Map<string, LooseFile[]>();
  for (const file of files) {
    const name = looseName(file).split("/").at(-1)!;
    const same = named.get(name);
    if (same) same.push(file);
    else named.set(name, [file]);
  }
  const groups = [...named].sort(([, a], [, b]) => total(b) - total(a));
  const text = (label: string, of: LooseFile[]) => (total(of) ? `${label} ${sizeText(total(of))}` : label);
  const parts = groups.slice(0, 5).map(([name, of]) => text(of.length > 1 ? `${name} ${of.length}개` : looseName(of[0]), of));
  const rest = groups.slice(5).flatMap(([, of]) => of);
  if (rest.length) parts.push(text(`그 밖에 ${rest.length}개`, rest));
  return parts.join(", ");
}
