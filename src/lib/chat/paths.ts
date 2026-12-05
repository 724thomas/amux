// File paths from Claude, the engine and git, brought to one spelling.
//
// On Windows the same file reaches the page three ways: Claude's tool inputs
// and the pane's cwd say `C:\work\src\a.ts`, while git (and so the file
// panel's root, see `workdir.rs`) says `C:/work`. Everything here compares
// paths by prefix with `/`, so Windows paths are turned to `/` once, where
// they come in, and the rest of the code stays as it is. Unix paths are
// returned untouched: a backslash is a legal (if rare) character in a Unix
// file name, never a separator.

/** `C:\x`, `C:/x` or `\\server\share`: a Windows absolute path. */
const WIN_ABS = /^(?:[A-Za-z]:[\\/]|\\\\)/;

/** A path with Windows separators turned to `/` and the drive letter upper
 *  case (`c:\a\b` → `C:/a/b`); anything else as it was. */
export function normPath(p: string): string {
  if (!WIN_ABS.test(p)) return p;
  const s = p.replace(/\\/g, "/");
  return /^[a-z]:/.test(s) ? s[0].toUpperCase() + s.slice(1) : s;
}

/** Absolute, on either platform (after `normPath`). */
export function isAbsPath(p: string): boolean {
  return p.startsWith("/") || /^[A-Za-z]:\//.test(p);
}

/** The folder a (normalized) path is in; a drive's root keeps its slash
 *  (`C:/a.txt` → `C:/`, since `C:` alone means "the current folder on C").
 *  "" when there is none. */
export function parentDir(p: string): string {
  const cut = p.lastIndexOf("/");
  if (cut < 0) return "";
  const dir = p.slice(0, cut);
  return dir === "" || /^[A-Za-z]:$/.test(dir) ? dir + "/" : dir;
}
