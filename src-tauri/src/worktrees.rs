//! The work folders (`git worktree`) on this computer: which are done with, why
//! the others are not, and removing one when the person says so.
//!
//! Nothing here deletes by itself, forces git, or deletes a branch. What git
//! does not track goes without a word from git, so it is listed first and the
//! person agrees to that list.
//!
//! Whatever is not certain makes a folder one to keep. Looking changes nothing
//! in a repository but the time on objects that git comes out with once more.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use std::{fs, io};

use amux_core::Engine;
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::commands::existing_folder;
use crate::workdir::{plain, run, Ran, GIT_TIMEOUT, NOISE};

/// The reason on a lock that amux put there.
const OURS: &str = "늘 남겨 둠";
/// How far below a root a repository is looked for.
const DEPTH: usize = 5;
/// A folder that changed within this time may be in use.
const RECENT_MS: u64 = 60 * 60 * 1000;
const MAX_BRANCHES: usize = 40;
/// Room for the file list of a very large repository. An answer that is longer
/// is no answer.
const MAX_OUTPUT: usize = 64 * 1024 * 1024;

/// What git keeps with a folder while it is in the middle of something there.
const BUSY: &[(&str, &str)] = &[
    ("rebase-merge", "rebase"),
    ("rebase-apply", "rebase"),
    ("MERGE_HEAD", "merge"),
    ("CHERRY_PICK_HEAD", "cherry-pick"),
    ("REVERT_HEAD", "revert"),
    ("BISECT_LOG", "bisect"),
    // More commits to come, and the one it stopped at was made by hand.
    ("sequencer", "cherry-pick"),
];

/// Folders that tools make, and make again when they are gone.
const REBUILT_FOLDERS: &[&str] = &[
    "node_modules",
    "bower_components",
    ".venv",
    "venv",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    ".tox",
    ".svelte-kit",
    ".next",
    ".nuxt",
    ".angular",
    ".vite",
    ".turbo",
    ".parcel-cache",
    ".gradle",
    "dist",
    "build",
    "coverage",
    ".nyc_output",
];
/// Those of the names that people use, too. With a `.gitignore` of its own such a
/// folder may be theirs.
const SHARED_NAMES: &[&str] = &["dist", "build", "coverage"];
const REBUILT_FILES: &[&str] = &[".DS_Store", "Thumbs.db", ".eslintcache"];
const REBUILT_ENDINGS: &[&str] = &[".pyc", ".pyo", ".tsbuildinfo"];
/// The part of a `target` folder that is cargo's. People keep things there too.
const CARGO_FOLDERS: &[&str] = &["debug", "release", "doc", "tmp", "package"];
const CARGO_FILES: &[&str] = &["CACHEDIR.TAG", ".rustc_info.json", ".future-incompat-report.json"];

#[derive(Debug, Clone, Serialize)]
pub struct Repo {
    /// The main folder.
    path: String,
    name: String,
    /// The branch work ends up in: the person's choice, else a guess.
    base: Option<String>,
    /// What else it could be, most recent commit first.
    branches: Vec<String>,
}

/// Why a folder is where it is in the list.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Why {
    // Nothing would be lost:
    /// Every commit is in the base branch.
    Merged { base: String },
    /// Its commits are not, but everything they changed is.
    Content { base: String },
    /// Every commit is on the server.
    Pushed,
    // Keep:
    /// The person marked it to stay (`ours`), or git has it locked for a reason of its own.
    Locked { ours: bool, reason: String },
    /// git is in the middle of something there ("rebase", "merge", ...).
    Busy { what: String },
    /// A tab of this amux is in it.
    Open,
    /// Another work folder is inside it.
    Nested,
    /// It changed less than an hour ago.
    Recent { minutes: u64 },
    /// `Tree::changes`
    Changes,
    /// Commits on no branch: only git's notes on this folder lead to them. `tip`:
    /// the last one, for a branch that saves them.
    Left { count: usize, tip: String },
    /// `Tree::commits`
    Commits,
    /// git could not say.
    Unknown { error: String },
}

impl Why {
    /// What a person who wants the folder gone is told. None: it may go.
    fn objection(&self, changes: usize, commits: usize) -> Option<String> {
        Some(match self {
            Why::Merged { .. } | Why::Content { .. } | Why::Pushed => return None,
            Why::Locked { ours: true, .. } => "늘 남겨 두기로 한 폴더입니다".into(),
            Why::Locked { reason, .. } if reason.is_empty() => "잠겨 있습니다".into(),
            Why::Locked { reason, .. } => format!("잠겨 있습니다: {reason}"),
            Why::Busy { what } => format!("{what} 하는 중입니다"),
            Why::Open => "이 폴더에서 연 탭이 있습니다. 탭을 닫고 다시 지우세요.".into(),
            Why::Nested => "안에 다른 작업 폴더가 있습니다".into(),
            Why::Recent { minutes } => {
                let when = if *minutes == 0 { "방금".into() } else { format!("{minutes}분 전에") };
                format!("{when} 바뀐 폴더입니다. 1시간 동안 바뀌지 않으면 지울 수 있습니다.")
            }
            Why::Changes => format!("커밋하지 않은 변경이 {changes}개 있습니다. 커밋하거나 되돌린 뒤 다시 지우세요."),
            Why::Left { count, tip } => {
                let way = format!("이 폴더에서 git branch 새이름 {tip} 로 브랜치를 만들어 두면 지울 수 있습니다.");
                format!("어느 브랜치에도 없는 커밋이 {count}개 있습니다. {way}")
            }
            Why::Commits => format!("이 컴퓨터에만 있는 커밋이 {commits}개 있습니다. 서버에 올린 뒤 다시 지우세요."),
            Why::Unknown { error } => format!("확인하지 못했습니다: {error}"),
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Verdict {
    /// 지워도 됨
    Free,
    /// 확인하고 지우기: git does not track some of what is in it
    Check,
    /// 남겨 둠
    Keep,
}

#[derive(Debug, Clone, Serialize)]
pub struct Tree {
    path: String,
    name: String,
    /// `Repo::path`.
    repo: String,
    /// None: no branch checked out.
    branch: Option<String>,
    verdict: Verdict,
    why: Why,
    /// Files that are not as they were committed, new ones too.
    changes: usize,
    /// Commits that are only on this computer.
    commits: usize,
    changed_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct Listing {
    repos: Vec<Repo>,
    trees: Vec<Tree>,
}

/// A file or folder git does not track.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Loose {
    /// Relative to the work folder; a folder ends in `/`.
    path: String,
    bytes: u64,
    /// How many files that is.
    files: u64,
    /// When something in it last changed.
    changed_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct Contents {
    /// What the disk gets back.
    freed: u64,
    /// Tools make these again.
    rebuilt: Vec<Loose>,
    /// Nobody does.
    lost: Vec<Loose>,
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// For the page as it is.
fn blind(e: impl std::fmt::Display) -> String {
    format!("폴더 안을 살펴보지 못해 지울 수 없습니다: {e}")
}

fn now_ms() -> u64 {
    since_epoch(SystemTime::now())
}

fn since_epoch(at: SystemTime) -> u64 {
    at.duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

fn modified_ms(meta: &fs::Metadata) -> u64 {
    meta.modified().map_or(0, since_epoch)
}

/// Where a path leads, symlinks resolved. None: nowhere.
fn real(path: &Path) -> Option<PathBuf> {
    path.canonicalize().ok().map(plain)
}

fn page_text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

/// The last part of a path.
fn name_of(path: &Path) -> String {
    page_text(path.file_name().map_or(path, Path::new))
}

/// What git or the disk has, as text. The name of a file need not be any: such
/// bytes are written out (`\xB0`), so that different names stay different.
fn text(bytes: &[u8]) -> String {
    let mut text = String::new();
    for part in bytes.utf8_chunks() {
        text.push_str(part.valid());
        text.extend(part.invalid().iter().map(|byte| format!("\\x{byte:02X}")));
    }
    text
}

// ---- asking git ---------------------------------------------------------------

/// git in `dir`, whatever repository this process was started in. It does not
/// write down what it finds out on the way.
fn git(dir: &Path) -> Command {
    let mut cmd = Command::new("git");
    for elsewhere in [
        "GIT_DIR",
        "GIT_COMMON_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    ] {
        cmd.env_remove(elsewhere);
    }
    // Not the settings of whoever runs the tests.
    #[cfg(test)]
    if dir.starts_with(std::env::temp_dir()) {
        cmd.env("GIT_CONFIG_GLOBAL", "/dev/null").env("GIT_CONFIG_SYSTEM", "/dev/null");
    }
    // Nor does it get from the server what a partial clone lacks.
    cmd.env("GIT_NO_LAZY_FETCH", "1");
    cmd.args(["--no-optional-locks", "-c", "core.fsmonitor=false", "-C"]).arg(dir).stderr(Stdio::piped());
    cmd
}

fn ask(dir: &Path, args: &[&str]) -> Result<String, String> {
    answer(run(git(dir).args(args), None, MAX_OUTPUT, Some(GIT_TIMEOUT))?)
}

/// A list of files from git, which has to have seen them all: it goes on past a
/// folder it may not read, and only mentions it.
fn ask_files(dir: &Path, args: &[&str]) -> Result<Vec<String>, String> {
    let ran = run(git(dir).args(args), None, MAX_OUTPUT, Some(GIT_TIMEOUT))?;
    if !ran.err.is_empty() {
        return Err(complaint(&ran.err));
    }
    Ok(answer(ran)?.split_terminator('\0').map(str::to_owned).collect())
}

/// What git said, if it did what it was asked and this is all of it.
fn answer(ran: Ran) -> Result<String, String> {
    if ran.code != Some(0) {
        return Err(complaint(&ran.err));
    }
    if ran.cut {
        return Err("git의 답이 너무 길어 다 읽지 못했습니다".into());
    }
    Ok(text(&ran.out))
}

/// The line that says what went wrong: warnings may come before it, and advice
/// after.
fn complaint(text: &str) -> String {
    let line = text.lines().find(|l| l.starts_with("fatal:")).or(text.lines().next());
    line.unwrap_or("git이 이유를 말하지 않고 실패했습니다").to_owned()
}

/// `work` on each of `items`, a few at a time.
fn each<T: Sync, R: Send>(items: &[T], work: impl Fn(&T) -> R + Sync) -> Vec<R> {
    let work = &work;
    let mut done = Vec::with_capacity(items.len());
    for few in items.chunks(8) {
        std::thread::scope(|s| {
            let started: Vec<_> = few.iter().map(|item| s.spawn(move || work(item))).collect();
            done.extend(started.into_iter().map(|t| t.join().expect("looking at a repository")));
        });
    }
    done
}

// ---- finding ------------------------------------------------------------------

/// The `.git` in a folder, followed to the data.
struct Link {
    /// The folder's own: `<common>/worktrees/<id>` for a work folder.
    own: PathBuf,
    /// What all folders of the repository share.
    common: PathBuf,
}

impl Link {
    fn linked(&self) -> bool {
        self.own.parent() == Some(&self.common.join("worktrees"))
    }
}

fn link(folder: &Path) -> Option<Link> {
    let dot = folder.join(".git");
    let own = if dot.is_dir() {
        dot
    } else {
        folder.join(fs::read_to_string(&dot).ok()?.strip_prefix("gitdir:")?.trim())
    };
    let common = match fs::read_to_string(own.join("commondir")) {
        Ok(to) => own.join(to.trim()),
        Err(_) => own.clone(),
    };
    Some(Link { own: real(&own)?, common: real(&common)? })
}

/// Whether a work folder of another repository is at `path` by now.
fn is_of_another(path: &Path, common: &Path) -> bool {
    link(path).is_some_and(|l| l.linked() && l.common != common)
}

/// Collect the repositories (`Link::common`) that have a folder in or under
/// `dir`, each with the first one we come across.
fn search(dir: &Path, depth: usize, found: &mut BTreeMap<PathBuf, PathBuf>) {
    if let Some(link) = link(dir) {
        found.entry(link.common).or_insert(dir.to_path_buf());
    }
    if depth == 0 {
        return;
    }
    for item in fs::read_dir(dir).into_iter().flatten().flatten() {
        let name = item.file_name().to_string_lossy().into_owned();
        let skip = name.starts_with('.') || NOISE.contains(&name.as_str());
        if !skip && item.file_type().is_ok_and(|t| t.is_dir()) {
            search(&item.path(), depth - 1, found);
        }
    }
}

/// A work folder, or the main one.
#[derive(Clone)]
struct Folder {
    /// As git spells it.
    listed: PathBuf,
    /// Where that is, symlinks resolved.
    path: PathBuf,
    /// In full, `refs/heads/...`.
    branch: Option<String>,
    /// The reason on its lock.
    locked: Option<String>,
}

#[derive(Debug, Clone)]
struct Branch {
    /// `refs/remotes/origin/main`: what git is given, since a tag may go by the
    /// short name too.
    full: String,
    short: String,
    /// In full, for a local branch that has one.
    upstream: String,
    /// The branch this one only stands for (`origin/HEAD`), in full.
    symref: String,
}

impl Branch {
    /// `fix/login` for `refs/heads/fix/login` and `refs/remotes/origin/fix/login`.
    fn name(&self) -> &str {
        let before = if self.on_server() { 3 } else { 2 };
        self.full.splitn(before + 1, '/').nth(before).unwrap_or("")
    }

    fn on_server(&self) -> bool {
        self.full.starts_with("refs/remotes/")
    }
}

/// What a look at a work folder comes to. See `Tree` for the most of it.
struct Judged {
    verdict: Verdict,
    why: Why,
    /// `Why::objection`
    objection: Option<String>,
    changes: usize,
    commits: usize,
    changed_ms: u64,
    /// The names of what git does not track and nobody makes again.
    lost: Vec<String>,
}

struct Repository {
    common: PathBuf,
    /// The main folder, then each work folder that is on the disk.
    folders: Vec<Folder>,
    /// Most recent commit first.
    branches: Result<Vec<Branch>, String>,
}

impl Repository {
    /// As git has it. `dir`: any of its folders.
    fn at(dir: &Path, common: &Path) -> Result<Self, String> {
        let listing = ask(dir, &["worktree", "list", "--porcelain", "-z"])?;
        let mut folders: Vec<Folder> = Vec::new();
        for record in listing.split("\0\0").filter(|r| !r.is_empty()) {
            let field = |key: &str| {
                let mut fields = record.split('\0').map(|f| f.split_once(' ').unwrap_or((f, "")));
                fields.find(|(k, _)| *k == key).map(|(_, value)| value.to_owned())
            };
            let listed = PathBuf::from(field("worktree").unwrap_or_default());
            let Some(path) = real(&listed) else { continue };
            if !is_of_another(&path, common) {
                folders.push(Folder { listed, path, branch: field("branch"), locked: field("locked") });
            }
        }
        let format = "--format=%(refname) %(refname:short) %(upstream) %(symref)";
        let branches = ask(dir, &["for-each-ref", "--sort=-committerdate", format, "refs/heads", "refs/remotes"]);
        let branch = |line: &str| {
            let mut parts = line.split(' ').map(str::to_owned);
            let mut next = || parts.next().unwrap_or_default();
            Branch { full: next(), short: next(), upstream: next(), symref: next() }
        };
        let branches = branches.map(|out| out.lines().map(branch).collect());
        Ok(Self { common: common.to_path_buf(), folders, branches })
    }

    /// The same when git will not say (it is too old, or the repository belongs
    /// to somebody else): from the note git keeps of where each work folder is,
    /// with its `error` in place of a verdict.
    fn unread(common: &Path, error: String) -> Self {
        let main = if common.ends_with(".git") { common.parent().unwrap_or(common) } else { common };
        let noted = fs::read_dir(common.join("worktrees")).into_iter().flatten().flatten().filter_map(|own| {
            let dot = fs::read_to_string(own.path().join("gitdir")).ok()?;
            real(own.path().join(dot.trim()).parent()?).filter(|path| !is_of_another(path, common))
        });
        let folder = |path: PathBuf| Folder { listed: path.clone(), path, branch: None, locked: None };
        let folders = std::iter::once(main.to_path_buf()).chain(noted).map(folder).collect();
        Self { common: common.to_path_buf(), folders, branches: Err(error) }
    }

    fn main(&self) -> &Folder {
        &self.folders[0]
    }

    /// The branch work ends up in: the one the person chose, if it is still
    /// there, else a guess.
    fn base(&self, chosen: Option<&String>) -> Option<&Branch> {
        let chosen = chosen.and_then(|c| self.branch_called(c));
        let full = |name: &str| self.real_branches().find(|b| b.full == name);
        chosen
            .or_else(|| {
                let out = full(self.main().branch.as_ref()?)?;
                full(&out.upstream)
            })
            .or_else(|| {
                let head = self.branches.iter().flatten().find(|b| b.full == "refs/remotes/origin/HEAD")?;
                full(&head.symref)
            })
            .or_else(|| {
                let usual = ["refs/remotes/origin/main", "refs/remotes/origin/master", "refs/heads/main", "refs/heads/master"];
                usual.into_iter().find_map(full)
            })
    }

    fn branch_called(&self, short: &str) -> Option<&Branch> {
        self.real_branches().find(|b| b.short == short)
    }

    /// All but `origin/HEAD` and the like.
    fn real_branches(&self) -> impl Iterator<Item = &Branch> {
        self.branches.iter().flatten().filter(|b| b.symref.is_empty())
    }

    /// The branches to choose a base from. `base` is always one of them.
    fn choices(&self, base: Option<&Branch>) -> Vec<String> {
        let is_base = |b: &Branch| base.is_some_and(|base| base.full == b.full);
        let on_server: HashSet<&str> = self.real_branches().filter(|b| b.on_server()).map(Branch::name).collect();
        let mut choices: Vec<&Branch> =
            self.real_branches().filter(|b| b.on_server() || is_base(b) || !on_server.contains(b.name())).collect();
        if let Some(at) = choices.iter().position(|b| is_base(b)).filter(|at| *at >= MAX_BRANCHES) {
            choices.swap(at, MAX_BRANCHES - 1);
        }
        choices.iter().take(MAX_BRANCHES).map(|b| b.short.clone()).collect()
    }

    // ---- judging --------------------------------------------------------------

    /// Whether `folder` may go, why, and what there is to lose in it.
    fn judge(&self, folder: &Folder, base: Option<&Branch>, open: &[PathBuf], now_ms: u64) -> Judged {
        let path = &folder.path;
        let link = self.link(folder);
        // This much is told of a folder that stays for another reason, too.
        let sure = || link.as_ref().map_err(String::clone);
        let status = sure().and_then(|_| status(path));
        let commits = sure().and_then(|_| commits_not_in(path, "--remotes"));
        let lost = status.as_ref().map_err(String::clone).and_then(|(_, ignored)| loose(path, ignored)).map(|(_, lost)| lost);
        let log = sure().and_then(|link| head_log(&link.own));

        // It changes with the files that would go for good, and leaves a trace
        // with git.
        let mut files: Vec<PathBuf> = lost.iter().flatten().map(|(path, _)| path.clone()).collect();
        files.extend(status.iter().flat_map(|(changed, _)| changed).map(|name| path.join(name)));
        files.extend(link.iter().flat_map(|l| ["HEAD", "COMMIT_EDITMSG", "ORIG_HEAD"].map(|name| l.own.join(name))));
        let last = newest(files).map_err(err);
        let own_ms = path.symlink_metadata().map_or(0, |meta| modified_ms(&meta));
        let changed_ms = own_ms.max(log.as_ref().map_or(0, |(ms, _)| *ms)).max(*last.as_ref().unwrap_or(&0));

        // The first of these that is so.
        let why = || -> Result<Why, String> {
            if let Some(reason) = &folder.locked {
                return Ok(Why::Locked { ours: reason == OURS, reason: reason.clone() });
            }
            let link = link.as_ref()?;
            if let Some((_, what)) = BUSY.iter().find(|(name, _)| link.own.join(name).exists()) {
                return Ok(Why::Busy { what: (*what).into() });
            }
            if self.folders.iter().any(|f| f.path != *path && f.path.starts_with(path)) {
                return Ok(Why::Nested);
            }
            if open.iter().any(|cwd| cwd.starts_with(path)) {
                return Ok(Why::Open);
            }
            let (changed, _) = status.as_ref()?;
            lost.as_ref()?;
            last.as_ref()?;
            let idle_ms = now_ms.saturating_sub(changed_ms);
            if idle_ms < RECENT_MS {
                return Ok(Why::Recent { minutes: idle_ms / 60_000 });
            }
            if !changed.is_empty() {
                return Ok(Why::Changes);
            }
            let (_, log) = log.as_ref()?;
            if let Some(why) = left(&self.main().path, link, log)? {
                return Ok(why);
            }
            self.branches.as_ref()?;
            // A branch says nothing about itself.
            if let Some(base) = base.filter(|b| Some(&b.full) != folder.branch.as_ref()) {
                if commits_not_in(path, &base.full)? == 0 {
                    return Ok(Why::Merged { base: base.short.clone() });
                }
                // On no branch, the commits themselves would go with the folder.
                if folder.branch.is_some() && landed(path, link, &base.full) {
                    return Ok(Why::Content { base: base.short.clone() });
                }
            }
            Ok(if *commits.as_ref()? == 0 { Why::Pushed } else { Why::Commits })
        };
        let why = why().unwrap_or_else(|error| Why::Unknown { error });

        let changes = status.map_or(0, |(changed, _)| changed.len());
        let commits = commits.unwrap_or(0);
        let objection = why.objection(changes, commits);
        let lost: Vec<String> = lost.unwrap_or_default().into_iter().map(|(_, name)| name).collect();
        let verdict = match objection {
            Some(_) => Verdict::Keep,
            None if lost.is_empty() => Verdict::Free,
            None => Verdict::Check,
        };
        Judged { verdict, why, objection, changes, commits, changed_ms, lost }
    }

    /// Where git keeps what it knows of `folder`. An error when asking git there
    /// would be asking about something else: without its `.git`, a folder is
    /// part of whatever repository is around it.
    fn link(&self, folder: &Folder) -> Result<Link, String> {
        if folder.listed.is_symlink() {
            return Err("폴더가 있던 자리에 심볼릭 링크가 있습니다".into());
        }
        let link = link(&folder.path).filter(|l| l.linked() && l.common == self.common);
        link.ok_or_else(|| "폴더의 .git이 이 저장소로 이어지지 않습니다".into())
    }
}

/// Files that are not as they were committed, new ones too (a renamed one is
/// one), and what git ignores: a folder as such when the rule is about it, else
/// each of the files.
fn status(folder: &Path) -> Result<(Vec<String>, HashSet<String>), String> {
    let args = ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored=matching"];
    let entries = ask_files(folder, &[&args[..], &["--ignore-submodules=none", "--find-renames"]].concat())?;
    let (mut changed, mut ignored) = (Vec::new(), HashSet::new());
    let mut entries = entries.into_iter();
    while let Some(mut state) = entries.next() {
        let name = state.split_off(3);
        if state == "!! " {
            ignored.insert(name);
            continue;
        }
        if state.contains(['R', 'C']) {
            entries.next(); // the name it had
        }
        changed.push(name);
    }
    // Tools put a rule about all of a folder into the folder, too.
    let all_of = |name: &String| {
        let dir = name.strip_suffix(".gitignore").filter(|dir| dir.ends_with('/'))?;
        let rules = fs::read_to_string(folder.join(name)).ok()?;
        rules.lines().any(|rule| rule == "*").then(|| dir.to_owned())
    };
    let whole: Vec<String> = ignored.iter().filter_map(all_of).collect();
    ignored.retain(|name| !whole.iter().any(|dir| name.starts_with(dir)));
    ignored.extend(whole);
    Ok((changed, ignored))
}

/// When the HEAD of a work folder (`own`: `Link::own`) last moved, and git's log
/// of all its moves.
fn head_log(own: &Path) -> Result<(u64, String), String> {
    if own.join("reftable").exists() {
        return Err("이 저장소의 기록 방식(reftable)은 아직 읽지 못합니다".into());
    }
    let log = text(&still(fs::read(own.join("logs/HEAD"))).map_err(err)?.unwrap_or_default());
    // `<from> <to> <who> <<mail>> <seconds> <zone>\t<what>`
    let seconds = log.lines().last().and_then(|l| l.split_once("> ")?.1.split(' ').next()?.parse::<u64>().ok());
    Ok((seconds.unwrap_or(0) * 1000, log))
}

/// `Why::Left`, if there are commits that were made in a work folder on no branch
/// and left behind for another place: nothing but its `log` leads to them, or a
/// stash. Not what the person threw away: by `--amend`, `reset` or `rebase`, or
/// with the branch it was on.
fn left(main: &Path, link: &Link, log: &str) -> Result<Option<Why>, String> {
    let (mut left, mut made) = (Vec::new(), HashSet::new());
    // Not left behind: what is checked out, and what a branch once had.
    let mut kept = format!("^worktrees/{}/HEAD", name_of(&link.own));
    let mut at = log.split(' ').next().unwrap_or("");
    // Made since the last move to another place, maybe on a branch. Where the log
    // has a gap, so may be what it goes on from: git drops lines that are old.
    let mut here = vec![at];
    for line in log.lines() {
        let (ids, what) = line.rsplit_once('\t').unwrap_or((line, ""));
        let mut ids = ids.split(' ');
        let (from, to) = (ids.next().unwrap_or(""), ids.next().unwrap_or(""));
        let (action, rest) = what.split_once(": ").unwrap_or((what, ""));
        // (`switch --orphan` goes without a line, too.)
        if from != at {
            left.push(at);
            made.extend(here.drain(..));
            here.push(from);
        }
        if action != "checkout" {
            let there_before = action == "reset"
                || action.is_empty() && from.starts_with("0000000") // the folder was made
                || action.ends_with("(start)") // rebase
                || action.ends_with("(abort)")
                || (action.starts_with("merge") || action.starts_with("pull")) && rest.starts_with("Fast-forward");
            if !there_before {
                here.push(to);
            }
        } else if !rest.strip_prefix("moving from ").unwrap_or(from).starts_with(from) {
            // It names the branch it was on. On none, that is the id, or nothing.
            here.clear();
            kept += &format!("\n^{from}");
        } else if to != from {
            // To the same commit is no move: `checkout -b` gives it a name.
            left.push(from);
            made.extend(here.drain(..));
        }
        at = to;
    }
    if made.is_empty() {
        return Ok(None);
    }
    // What only `ids` lead to, and nothing `known`. (`--stdin` goes by what is
    // before it.) Of the logs of HEAD, only that of the folder we ask in counts
    // here. The main one stays.
    let only = |ids: &[&str], known: &[&str]| {
        let mut cmd = git(main);
        cmd.args(["rev-list", "--ignore-missing", "--stdin", "--not", "--single-worktree"]).args(known);
        let ids = format!("{}\n{kept}", ids.join("\n"));
        answer(run(&mut cmd, Some(ids.as_bytes()), MAX_OUTPUT, Some(GIT_TIMEOUT))?)
    };
    let mut lost = only(&left, &["--all", "--reflog"])?;
    // A stash leads to the commit it was made on, but is gone once it is used.
    let stashes = text(&still(fs::read(link.common.join("logs/refs/stash"))).map_err(err)?.unwrap_or_default());
    let stashes: Vec<&str> = stashes.lines().filter_map(|line| line.split(' ').nth(1)).collect();
    if !stashes.is_empty() {
        let known = ["--exclude=refs/stash", "--all"];
        // Also to one that was thrown away since, which `left` does not lead to.
        let near = only(&left, &known)?;
        lost.extend(only(&stashes, &known)?.split_inclusive('\n').filter(|id| near.contains(id)));
    }
    let lost: Vec<&str> = lost.lines().filter(|id| made.contains(id)).collect();
    let tip = left.iter().rev().find(|id| lost.contains(id)).or(lost.first());
    Ok(tip.map(|tip| Why::Left { count: lost.len(), tip: tip[..8].into() }))
}

/// `which`: a branch in full, or `--remotes`.
fn commits_not_in(folder: &Path, which: &str) -> Result<usize, String> {
    ask(folder, &["rev-list", "--count", "HEAD", "--not", which, "--"])?.trim().parse().map_err(err)
}

/// Whether merging the folder's commits into `base` would change nothing: all
/// they did is in there, as after a squash. No, too, when git cannot tell.
///
/// It is asked in an empty repository that borrows the objects of the real one:
/// what the merge comes out with stays there, and nobody's settings apply. A
/// merge driver is a command. It may put files next to what it merges, and
/// leave out a change without a word.
fn landed(folder: &Path, link: &Link, base: &str) -> bool {
    // The two, where they part (`^<id>`), and what is in `base`. Once they have
    // merged each other they part in several places, and git may take what only
    // one of them has for settled.
    let ids = ask(folder, &["rev-parse", &format!("HEAD...{base}"), &format!("{base}^{{tree}}")]).unwrap_or_default();
    let [base, head, _, tree] = ids.lines().collect::<Vec<_>>()[..] else { return false };

    let scratch = std::env::temp_dir().join(format!("amux-merge-{}", uuid::Uuid::new_v4()));
    let objects = link.common.join("objects").to_string_lossy().replace('\\', "\\\\").replace('"', "\\\"");
    let make = || {
        fs::create_dir_all(scratch.join("objects/info"))?;
        fs::create_dir(scratch.join("refs"))?;
        fs::write(scratch.join("HEAD"), "ref: refs/heads/none\n")?;
        fs::write(scratch.join("objects/info/alternates"), format!("\"{objects}\"\n"))
    };
    let mut cmd = git(&scratch);
    cmd.env("GIT_DIR", &scratch);
    cmd.envs([("GIT_CONFIG_GLOBAL", "/dev/null"), ("GIT_CONFIG_SYSTEM", "/dev/null"), ("GIT_ATTR_NOSYSTEM", "1")]);
    cmd.args(["-c", "core.attributesFile=", "merge-tree", "--write-tree", base, head]);
    let merged = make().map_err(err).and_then(|()| answer(run(&mut cmd, None, MAX_OUTPUT, Some(GIT_TIMEOUT))?));
    let _ = fs::remove_dir_all(&scratch);
    merged.is_ok_and(|out| out.lines().next() == Some(tree))
}

fn list(roots: &[String], bases: &HashMap<String, String>, open: &[PathBuf], now_ms: u64) -> Result<Listing, String> {
    // Without git, say that, not that there are no work folders.
    ask(Path::new("."), &["version"])?;
    let mut found = BTreeMap::new();
    for root in roots.iter().filter_map(|root| existing_folder(root).ok()) {
        search(&root, DEPTH, &mut found);
    }
    let found: Vec<_> = found.into_iter().collect();
    let mut repositories = each(&found, |(common, folder)| {
        Repository::at(folder, common).unwrap_or_else(|error| Repository::unread(common, error))
    });
    repositories.retain(|r| r.folders.len() > 1);

    let repos: Vec<Repo> = repositories
        .iter()
        .map(|r| {
            let path = page_text(&r.main().path);
            let base = r.base(bases.get(&path));
            Repo { name: name_of(&r.main().path), base: base.map(|b| b.short.clone()), branches: r.choices(base), path }
        })
        .collect();
    let folders: Vec<_> = repositories
        .iter()
        .zip(&repos)
        .flat_map(|(r, repo)| r.folders[1..].iter().map(move |folder| (r, repo, folder)))
        .collect();
    let trees = each(&folders, |(r, repo, folder)| {
        let base = repo.base.as_ref().and_then(|b| r.branch_called(b));
        let judged = r.judge(folder, base, open, now_ms);
        Tree {
            path: page_text(&folder.path),
            name: name_of(&folder.path),
            repo: repo.path.clone(),
            branch: folder.branch.as_ref().map(|b| b.strip_prefix("refs/heads/").unwrap_or(b).to_owned()),
            verdict: judged.verdict,
            why: judged.why,
            changes: judged.changes,
            commits: judged.commits,
            changed_ms: judged.changed_ms,
        }
    });
    Ok(Listing { repos, trees })
}

// ---- what is in one -----------------------------------------------------------

/// Something on the disk, and its name from the work folder on. That of a folder
/// ends in `/`.
type Named = (PathBuf, String);

/// What is in `dir`. `rel`: its name.
fn entries(dir: &Path, rel: &str) -> io::Result<Vec<Named>> {
    let entry = |item: io::Result<fs::DirEntry>| {
        let item = item?;
        let slash = if item.file_type()?.is_dir() { "/" } else { "" };
        Ok((item.path(), format!("{rel}{}{slash}", text(item.file_name().as_encoded_bytes()))))
    };
    let all = fs::read_dir(dir).and_then(|items| items.map(entry).collect());
    all.map_err(|e: io::Error| io::Error::new(e.kind(), format!("{}: {e}", dir.display())))
}

/// None: it is gone. Someone may be building in there meanwhile.
fn still<T>(got: io::Result<T>) -> io::Result<Option<T>> {
    match got {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        got => got.map(Some),
    }
}

/// What in a work folder git does not track: what tools make again, and what
/// nobody does. `ignored`: what git says it ignores.
///
/// It is taken from the disk, because git keeps quiet about more than that:
/// files marked as not to be looked at (`S`, or a small letter), files in the
/// folder of a submodule that is not checked out, a repository made in a folder
/// that has tracked files, sockets.
fn loose(tree: &Path, ignored: &HashSet<String>) -> Result<(Vec<Named>, Vec<Named>), String> {
    // (Without `--sparse`, git unfolds a sparse index, and may write objects.)
    let tracked = ask_files(tree, &["ls-files", "-z", "-v", "--sparse"])?;
    let watched = tracked.iter().filter_map(|t| t.strip_prefix("H ").or(t.strip_prefix("M "))).collect();
    // People keep things next to what cargo makes.
    let is_target = |name: &&str| *name == "target/" || name.ends_with("/target/");
    let mut above: HashSet<&str> = ignored.iter().map(String::as_str).filter(is_target).collect();
    for name in tracked.iter().filter_map(|t| t.get(2..)).chain(ignored.iter().map(String::as_str)) {
        for (end, _) in name.trim_end_matches('/').rmatch_indices('/') {
            if !above.insert(&name[..=end]) {
                break;
            }
        }
    }
    let mut all = Vec::new();
    untracked(tree, "", &watched, &above, &mut all).map_err(err)?;
    all.sort_by(|a, b| a.1.cmp(&b.1));
    Ok(all.into_iter().partition(|(path, name)| is_rebuilt(path, name, ignored)))
}

/// Add what is under `dir` and is not one of the files git keeps an eye on
/// (`watched`): one by one in the folders `above` what git told of, else as a
/// whole.
fn untracked(
    dir: &Path,
    rel: &str,
    watched: &HashSet<&str>,
    above: &HashSet<&str>,
    all: &mut Vec<Named>,
) -> io::Result<()> {
    for (path, name) in entries(dir, rel)? {
        // The first is the way to the repository itself.
        if name == ".git" || watched.contains(name.as_str()) {
            continue;
        }
        if above.contains(name.as_str()) {
            untracked(&path, &name, watched, above, all)?;
        } else if !name.ends_with('/') || holds_files(&path)? {
            all.push((path, name));
        }
    }
    Ok(())
}

/// Whether tools make it again: git ignores it, and it goes by a name of theirs.
/// Not the names of the folders it is in: git tells of what is in a folder one
/// by one when the folder is not all a tool's.
fn is_rebuilt(path: &Path, name: &str, ignored: &HashSet<String>) -> bool {
    let bare = name.trim_end_matches('/');
    let (within, own) = bare.split_at(bare.rfind('/').map_or(0, |slash| slash + 1));
    let in_target = within == "target/" || within.ends_with("/target/");
    if !(ignored.contains(name) || in_target && ignored.contains(within)) {
        return false;
    }
    if bare == name {
        return REBUILT_FILES.contains(&own)
            || REBUILT_ENDINGS.iter().any(|end| own.ends_with(end))
            || in_target && CARGO_FILES.contains(&own);
    }
    // `x86_64-unknown-linux-gnu`
    let for_a_machine = || own.matches('-').count() >= 2 && ["debug", "release"].iter().any(|p| path.join(p).is_dir());
    let may_be_theirs = || SHARED_NAMES.contains(&own) && path.join(".gitignore").exists();
    REBUILT_FOLDERS.contains(&own) && !may_be_theirs() || in_target && (CARGO_FOLDERS.contains(&own) || for_a_machine())
}

fn holds_files(dir: &Path) -> io::Result<bool> {
    for (path, name) in entries(dir, "")? {
        if !name.ends_with('/') || holds_files(&path)? {
            return Ok(true);
        }
    }
    Ok(false)
}

/// When the last change was in any of `todo` and what is in them. The time of a
/// folder tells of what is no longer there.
fn newest(mut todo: Vec<PathBuf>) -> io::Result<u64> {
    let mut last = 0;
    while let Some(path) = todo.pop() {
        let Some(meta) = still(path.symlink_metadata())? else { continue };
        last = last.max(modified_ms(&meta));
        if meta.is_dir() {
            todo.extend(still(entries(&path, ""))?.into_iter().flatten().map(|(path, _)| path));
        }
    }
    Ok(last)
}

/// What the disk gets back when `tree` goes, and what there is in each of
/// `parts`. A file with several names (hard links) counts once, and only when
/// all of them are in here. An error when there are other repositories in it:
/// nobody has looked at what would go with those.
fn measure(tree: &Path, parts: Vec<Named>) -> Result<(u64, Vec<Loose>), String> {
    let (mut freed, mut found, mut places, mut others) = (0, Vec::new(), HashMap::new(), Vec::new());
    for (path, name) in parts {
        places.insert(path, found.len());
        found.push(Loose { path: name, bytes: 0, files: 0, changed_ms: 0 });
    }
    // The names of a file not met yet, and which of `parts` it is in.
    let mut several: HashMap<(u64, u64), (u64, Option<usize>)> = HashMap::new();
    let mut todo = vec![(tree.to_path_buf(), None)];
    while let Some((path, within)) = todo.pop() {
        if path.ends_with(".git") && path.parent() != Some(tree) {
            others.extend(path.parent().and_then(|at| at.strip_prefix(tree).ok()).map(page_text));
            continue;
        }
        let Some(meta) = still(path.symlink_metadata()).map_err(blind)? else { continue };
        let within = within.or_else(|| places.get(&path).copied());
        if let Some(i) = within {
            found[i].changed_ms = found[i].changed_ms.max(modified_ms(&meta));
        }
        if meta.is_dir() {
            let inside = still(entries(&path, "")).map_err(blind)?;
            todo.extend(inside.into_iter().flatten().map(|(path, _)| (path, within)));
            continue;
        }
        let (bytes, links, id) = on_disk(&meta);
        let (left, place) = if links > 1 {
            let seen = several.entry(id).or_insert((links, None));
            *seen = (seen.0.saturating_sub(1), seen.1.or(within));
            *seen
        } else {
            (0, within)
        };
        if left == 0 {
            freed += bytes;
            if let Some(i) = place {
                found[i].bytes += bytes;
            }
        }
        if let Some(i) = within {
            found[i].files += 1;
        }
    }
    if !others.is_empty() {
        others.sort();
        let more = if others.len() > 3 { format!(" 외 {}개", others.len() - 3) } else { String::new() };
        others.truncate(3);
        let names = others.join(", ");
        return Err(format!("지울 수 없습니다. 안에 다른 git 저장소가 있습니다: {names}{more}. 먼저 옮기거나 지워 주세요."));
    }
    Ok((freed, found))
}

/// What a file takes, how many names it has, and which one it is.
#[cfg(unix)]
fn on_disk(meta: &fs::Metadata) -> (u64, u64, (u64, u64)) {
    use std::os::unix::fs::MetadataExt;
    (meta.blocks() * 512, meta.nlink(), (meta.dev(), meta.ino()))
}

#[cfg(not(unix))]
fn on_disk(meta: &fs::Metadata) -> (u64, u64, (u64, u64)) {
    (meta.len(), 1, (0, 0))
}

fn contents(path: &Path) -> Result<Contents, String> {
    let (repository, folder) = work_folder(path).map_err(blind)?;
    // git keeps the submodules here that were checked out in the folder. As long
    // as it does it removes the folder only by force, whatever is left there.
    if repository.link(&folder).map_err(blind)?.own.join("modules").is_dir() {
        let way = "서브모듈 안에도 올리지 않은 커밋이나 변경이 없으면 터미널에서 git worktree remove --force 로 지우세요.";
        return Err(format!("지울 수 없습니다. 서브모듈이 있는 폴더는 git이 지워 주지 않습니다. {way}"));
    }
    let (_, ignored) = status(path).map_err(blind)?;
    let (mut parts, lost) = loose(path, &ignored).map_err(blind)?;
    let tools = parts.len();
    parts.extend(lost);
    let (freed, mut rebuilt) = measure(path, parts)?;
    let lost = rebuilt.split_off(tools);
    Ok(Contents { freed, rebuilt, lost })
}

/// The work folder at `path`, spelled as in the list. Nothing else gets past
/// here: not a main folder, not one in or around a work folder, and not a way
/// to one through a symlink.
fn work_folder(path: &Path) -> Result<(Repository, Folder), String> {
    let none = || format!("작업 폴더가 아닙니다: {}", path.display());
    let link = link(path).filter(Link::linked).ok_or_else(none)?;
    let repository = Repository::at(path, &link.common)?;
    let folder = repository.folders[1..].iter().find(|f| f.path == path).cloned().ok_or_else(none)?;
    Ok((repository, folder))
}

// ---- removing, and marking to stay ----------------------------------------------

/// `open`: where the panes are, see `open_folders`.
fn remove(
    path: &Path,
    base: Option<&str>,
    mut agreed: Vec<Loose>,
    open: impl Fn() -> Vec<PathBuf>,
    now_ms: u64,
) -> Result<(), String> {
    let (repository, folder) = work_folder(path)?;
    let own = repository.link(&folder).map_err(blind)?.own;
    let base = base.and_then(|b| repository.branch_called(b));
    can_all_go(path)?;
    let lost = contents(path)?.lost;
    // The last look. It is quicker than the two above, and sees what has changed
    // while they went on, a tab that was opened there too. Nothing comes between
    // it and the removal.
    let judged = repository.judge(&folder, base, &open(), now_ms);
    if let Some(objection) = judged.objection {
        return Err(format!("지우지 않았습니다. {objection}"));
    }
    agreed.sort();
    if agreed != lost || !judged.lost.iter().eq(agreed.iter().map(|l| &l.path)) {
        return Err("그사이 git에 없는 파일이 바뀌었습니다. 다시 확인해 주세요.".into());
    }
    outcome(take_away(&repository.main().path, &folder.listed)?, path, &own)
}

/// What the removal of `folder` has come to. `own`: `Link::own`.
fn outcome(ran: Ran, folder: &Path, own: &Path) -> Result<(), String> {
    if ran.code == Some(0) {
        return Ok(());
    }
    let error = if ran.err.is_empty() { complaint("") } else { ran.err };
    // Once it has begun, git forgets the folder even when it cannot finish.
    // Killed (no code), it has not come to that.
    if folder.exists() && (ran.code.is_none() || !own.exists()) {
        return Err(format!("일부만 지워졌습니다. 남은 것은 {} 에 있습니다. {error}", folder.display()));
    }
    Err(error)
}

/// Two folders whose names differ in upper and lower case only are two, whatever
/// the repository says of the disk (it may come from a Mac).
const BY_THE_LETTER: [&str; 2] = ["-c", "core.ignorecase=false"];

/// The removal itself. git looks for changes once more here, and is told to
/// count new files whatever the person's settings say. It gets the time it
/// needs: ended early, it leaves half a folder.
fn take_away(main: &Path, folder: &Path) -> Result<Ran, String> {
    let args = ["-c", "status.showUntrackedFiles=all", "worktree", "remove", "--"];
    run(git(main).args(BY_THE_LETTER).args(args).arg(folder), None, MAX_OUTPUT, None)
}

/// An error when something in `tree` is not ours to delete, such as what a
/// container left as root. git stops there, after it has deleted much of the
/// rest. What is mounted there it empties, wherever that comes from.
#[cfg(unix)]
fn can_all_go(tree: &Path) -> Result<(), String> {
    use std::os::unix::fs::MetadataExt;
    let mounted = |at: &Path| {
        let way = "마운트를 해제한 뒤 다시 지우세요.";
        format!("지우지 않았습니다. 안에 마운트된 것이 있습니다: {}. {way}", at.display())
    };
    #[cfg(target_os = "linux")]
    if let Some(at) = mount_in(tree, &fs::read("/proc/self/mountinfo").map_err(blind)?) {
        return Err(mounted(&at));
    }
    let top = tree.symlink_metadata().map_err(blind)?;
    let mut todo = vec![tree.to_path_buf()];
    while let Some(dir) = todo.pop() {
        let meta = dir.symlink_metadata().map_err(blind)?;
        if meta.dev() != top.dev() {
            return Err(mounted(&dir));
        }
        let inside = entries(&dir, "").map_err(blind)?;
        if !inside.is_empty() && (meta.uid() != top.uid() || meta.mode() & 0o300 != 0o300) {
            return Err(format!("지우지 않았습니다. 안에 지울 권한이 없는 폴더가 있습니다: {}", dir.display()));
        }
        todo.extend(inside.into_iter().filter(|(_, name)| name.ends_with('/')).map(|(path, _)| path));
    }
    Ok(())
}

#[cfg(not(unix))]
fn can_all_go(_tree: &Path) -> Result<(), String> {
    Ok(())
}

/// Where in `tree`, or at it, something is mounted. `info`: what is in
/// `/proc/self/mountinfo`. A folder of the same disk (`mount --bind`) shows
/// nowhere else.
#[cfg(target_os = "linux")]
fn mount_in(tree: &Path, info: &[u8]) -> Option<PathBuf> {
    use std::os::unix::ffi::OsStringExt;
    let places = info.split(|b| *b == b'\n').filter_map(|line| line.split(|b| *b == b' ').nth(4));
    let mut places = places.map(|place| {
        // Blanks, line breaks and backslashes are written out: `\040`.
        let mut parts = place.split(|b| *b == b'\\');
        let mut at = parts.next().unwrap_or_default().to_vec();
        for part in parts {
            let (octal, rest) = part.split_at(3);
            at.push(octal.iter().fold(0, |n, digit| n * 8 + (digit - b'0')));
            at.extend(rest);
        }
        PathBuf::from(std::ffi::OsString::from_vec(at))
    });
    places.find(|at| at.starts_with(tree))
}

fn keep(path: &Path, keep: bool) -> Result<(), String> {
    let (repository, folder) = work_folder(path)?;
    let args: &[&str] = match (keep, folder.locked.as_deref()) {
        (true, Some(OURS)) | (false, None) => return Ok(()),
        (true, _) => &["worktree", "lock", "--reason", OURS, "--"],
        (false, Some(OURS)) => &["worktree", "unlock", "--"],
        (false, Some(_)) => return Err("amux에서 건 잠금이 아니어서 풀지 않았습니다".into()),
    };
    let mut cmd = git(&repository.main().path);
    cmd.args(BY_THE_LETTER).args(args).arg(&folder.listed);
    answer(run(&mut cmd, None, MAX_OUTPUT, Some(GIT_TIMEOUT))?).map(drop)
}

// ---- commands -----------------------------------------------------------------

/// Where the panes of this amux are.
fn open_folders(engine: &Engine) -> Vec<PathBuf> {
    engine.snapshot().panes.iter().filter_map(|p| real(Path::new(p.meta.cwd.as_ref()?))).collect()
}

/// Look for repositories under `roots` and judge their work folders. `bases`:
/// the base branch the person chose, by `Repo::path`.
#[tauri::command]
pub async fn worktrees_list(
    engine: State<'_, Arc<Engine>>,
    roots: Vec<String>,
    bases: HashMap<String, String>,
) -> Result<Listing, String> {
    let open = open_folders(&engine);
    tauri::async_runtime::spawn_blocking(move || list(&roots, &bases, &open, now_ms())).await.map_err(err)?
}

/// How big one is and what in it git does not track (slow for a big folder). An
/// error is one that keeps it from being removed, in words for the person.
#[tauri::command]
pub async fn worktree_contents(path: String) -> Result<Contents, String> {
    tauri::async_runtime::spawn_blocking(move || contents(Path::new(&path))).await.map_err(err)?
}

/// Remove one, if it still may be: judged again here, and `agreed` (the `lost`
/// the person saw) must still be all there is to lose, as it was then.
#[tauri::command]
pub async fn worktree_remove(
    engine: State<'_, Arc<Engine>>,
    path: String,
    base: Option<String>,
    agreed: Vec<Loose>,
) -> Result<(), String> {
    let engine = Arc::clone(&engine);
    let work = move || remove(Path::new(&path), base.as_deref(), agreed, || open_folders(&engine), now_ms());
    tauri::async_runtime::spawn_blocking(work).await.map_err(err)?
}

/// 늘 남겨 둠, or 풀기: git's own lock on the folder.
#[tauri::command]
pub async fn worktree_keep(path: String, keep: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || self::keep(Path::new(&path), keep)).await.map_err(err)?
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Long enough ago for a folder to be out of use.
    const LATER: u64 = 2 * RECENT_MS;

    /// A folder of its own for one test: `server`, and `main`, a clone of it.
    struct Lab(PathBuf);

    impl Drop for Lab {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    impl Lab {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("amux-worktrees-test-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(dir.join("server")).unwrap();
            let lab = Lab(dir.canonicalize().unwrap());
            lab.git("server", &["init", "-q", "-b", "main"]);
            lab.write("server/a.txt", "1\n2\n3\n4\n5\n6\n7\n8\n");
            lab.write("server/src/b.txt", "b\n");
            lab.write("server/.gitignore", "node_modules/\ntarget/\nign/\n.env\n*.log\n");
            lab.commit("server", "first");
            lab.git("", &["clone", "-q", "server", "main"]);
            lab
        }

        fn at(&self, name: &str) -> PathBuf {
            self.0.join(name)
        }

        fn git(&self, dir: &str, args: &[&str]) -> String {
            let out = self.try_git(dir, args);
            assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
            String::from_utf8_lossy(&out.stdout).trim().to_owned()
        }

        fn try_git(&self, dir: &str, args: &[&str]) -> std::process::Output {
            let who = ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"];
            let mut cmd = git(&self.at(dir));
            cmd.env_remove("GIT_NO_LAZY_FETCH").env("GIT_EDITOR", "true").args(who).args(args).output().unwrap()
        }

        fn write(&self, name: &str, text: &str) {
            fs::create_dir_all(self.at(name).parent().unwrap()).unwrap();
            fs::write(self.at(name), text).unwrap();
        }

        fn commit(&self, dir: &str, what: &str) {
            self.git(dir, &["add", "-A"]);
            self.git(dir, &["commit", "-q", "-m", what]);
        }

        /// A work folder of `main` next to it, on a branch of the same name.
        fn tree(&self, name: &str) -> PathBuf {
            self.git("main", &["worktree", "add", "-q", "-b", name, &format!("../{name}")]);
            self.at(name)
        }

        fn list(&self) -> Listing {
            let roots = [page_text(&self.0)];
            list(&roots, &HashMap::new(), &[], now_ms() + LATER).unwrap()
        }

        /// `idle_ms` after the last change in it.
        fn look(&self, name: &str, base: Option<&str>, open: &[PathBuf], idle_ms: u64) -> Judged {
            let (repo, folder) = work_folder(&self.at(name)).unwrap();
            let base = match base {
                Some(base) => Some(repo.branch_called(base).unwrap()),
                None => repo.base(None),
            };
            let last = repo.judge(&folder, base, open, 0).changed_ms;
            repo.judge(&folder, base, open, last + idle_ms)
        }

        fn judge(&self, name: &str, base: Option<&str>, open: &[PathBuf], idle_ms: u64) -> (Verdict, Why) {
            let judged = self.look(name, base, open, idle_ms);
            (judged.verdict, judged.why)
        }

        fn why(&self, name: &str) -> (Verdict, Why) {
            self.judge(name, None, &[], LATER)
        }

        /// Why, how many changes, and how many commits that are only here.
        fn counts(&self, name: &str) -> (Why, usize, usize) {
            let judged = self.look(name, None, &[], LATER);
            (judged.why, judged.changes, judged.commits)
        }

        /// Its files change `ms` after 1970: all there are at the time.
        #[cfg(unix)]
        fn age(&self, name: &str, ms: u64) {
            let mut todo = vec![self.at(name), self.own(name)];
            while let Some(path) = todo.pop() {
                let meta = path.symlink_metadata().unwrap();
                if meta.is_dir() {
                    todo.extend(fs::read_dir(&path).unwrap().map(|item| item.unwrap().path()));
                }
                if !meta.is_symlink() {
                    touch(&path, ms);
                }
            }
        }

        /// Where git keeps what it knows of a work folder.
        fn own(&self, name: &str) -> PathBuf {
            link(&self.at(name)).unwrap().own
        }

        fn unknown(&self, name: &str) -> String {
            let listing = self.list();
            let tree = listing.trees.iter().find(|t| t.name == name).unwrap_or_else(|| panic!("{name}: {listing:?}"));
            match &tree.why {
                Why::Unknown { error } if tree.verdict == Verdict::Keep => error.clone(),
                why => panic!("{name}: {why:?}"),
            }
        }
    }

    /// Everything under `dir`, with its size and time. Not the time on git's
    /// objects: git sets it when it comes out with one that is there already.
    fn state(dir: &Path) -> BTreeMap<PathBuf, (u64, SystemTime)> {
        let mut all = BTreeMap::new();
        let mut todo = vec![dir.to_path_buf()];
        while let Some(path) = todo.pop() {
            let meta = path.symlink_metadata().unwrap();
            if meta.is_dir() {
                todo.extend(fs::read_dir(&path).unwrap().map(|item| item.unwrap().path()));
            }
            let object = meta.is_file() && path.components().any(|c| c.as_os_str() == "objects");
            all.insert(path, (meta.len(), if object { UNIX_EPOCH } else { meta.modified().unwrap() }));
        }
        all
    }

    fn origin_main() -> String {
        "origin/main".into()
    }

    #[cfg(unix)]
    fn touch(path: &Path, ms: u64) {
        let time = UNIX_EPOCH + std::time::Duration::from_millis(ms);
        fs::File::open(path).unwrap().set_modified(time).unwrap();
    }

    #[test]
    fn the_first_reason_that_applies_is_given() {
        let lab = Lab::new();
        let tree = lab.tree("work");
        // This one is not in the other.
        let beside = lab.tree("work2");
        let merged = (Verdict::Free, Why::Merged { base: origin_main() });
        assert_eq!(lab.why("work"), merged);

        lab.write("work/a.txt", "1\ntwo\n3\n4\n5\n6\n7\n8\n");
        lab.commit("work", "only here");
        assert_eq!(lab.why("work"), (Verdict::Keep, Why::Commits));
        lab.git("work", &["push", "-q", "origin", "work"]);
        assert_eq!(lab.why("work"), (Verdict::Free, Why::Pushed));
        // Squashed, and the file went on changing after.
        lab.write("server/a.txt", "1\ntwo\n3\n4\n5\n6\n7\neight\n");
        lab.commit("server", "squashed");
        lab.git("main", &["fetch", "-q"]);
        assert_eq!(lab.why("work"), (Verdict::Free, Why::Content { base: origin_main() }));
        lab.git("server", &["merge", "-q", "-m", "merged", "work"]);
        lab.git("main", &["fetch", "-q"]);
        assert_eq!(lab.why("work"), merged);

        lab.write("work/new.txt", "new\n");
        assert_eq!(lab.why("work"), (Verdict::Keep, Why::Changes));
        let minutes = 60_000;
        assert_eq!(lab.judge("work", None, &[], RECENT_MS).1, Why::Changes);
        assert_eq!(lab.judge("work", None, &[], RECENT_MS - 1).1, Why::Recent { minutes: 59 });
        assert_eq!(lab.judge("work", None, &[], 19 * minutes).1, Why::Recent { minutes: 19 });
        assert_eq!(lab.judge("work", None, &[beside], 0).1, Why::Recent { minutes: 0 });
        assert_eq!(lab.judge("work", None, &[tree.join("src")], 0).1, Why::Open);
        let open = [tree];
        assert_eq!(lab.judge("work", None, &open, 0).1, Why::Open);
        lab.git("work", &["worktree", "add", "-q", "-b", "inner", "ign/inner"]);
        assert_eq!(lab.judge("work", None, &open, 0), (Verdict::Keep, Why::Nested));
        for (left, what) in BUSY {
            fs::write(lab.own("work").join(left), "").unwrap();
            assert_eq!(lab.why("work"), (Verdict::Keep, Why::Busy { what: (*what).into() }), "{left}");
            fs::remove_file(lab.own("work").join(left)).unwrap();
        }
        fs::write(lab.own("work").join("MERGE_HEAD"), "").unwrap();
        for (reason, ours) in [("휴대용 디스크\n둘째 줄", false), ("", false), (OURS, true)] {
            lab.git("main", &["worktree", "lock", "--reason", reason, "../work"]);
            assert_eq!(lab.why("work"), (Verdict::Keep, Why::Locked { ours, reason: reason.into() }));
            lab.git("main", &["worktree", "unlock", "../work"]);
        }
    }

    #[test]
    fn a_cherry_pick_with_more_to_come_is_under_way() {
        let lab = Lab::new();
        for (name, text) in [("a.txt", "theirs\n"), ("c.txt", "c\n")] {
            lab.write(&format!("server/{name}"), text);
            lab.commit("server", name);
        }
        lab.tree("work");
        lab.git("main", &["fetch", "-q"]);
        lab.write("work/a.txt", "ours\n");
        lab.commit("work", "ours");
        let pick = git(&lab.at("work")).args(["cherry-pick", "origin/main~1", "origin/main"]).output().unwrap();
        assert!(!pick.status.success(), "it stops at the first");
        lab.write("work/a.txt", "both\n");
        lab.commit("work", "both, by hand");
        lab.git("work", &["push", "-q", "origin", "work"]);
        assert!(!lab.own("work").join("CHERRY_PICK_HEAD").exists());
        assert_eq!(lab.why("work"), (Verdict::Keep, Why::Busy { what: "cherry-pick".into() }));
    }

    #[test]
    fn what_is_left_to_do_is_counted_whatever_the_reason() {
        let lab = Lab::new();
        let tree = lab.tree("work");
        lab.write("work/a.txt", "only here\n");
        lab.commit("work", "only here");
        lab.write("work/a.txt", "changed\n");
        lab.write("work/new.txt", "new\n");
        assert_eq!(lab.counts("work"), (Why::Changes, 2, 1));
        let counts = |open: &[PathBuf]| {
            let judged = lab.look("work", None, open, 0);
            (judged.why, judged.changes, judged.commits)
        };
        assert_eq!(counts(&[]), (Why::Recent { minutes: 0 }, 2, 1));
        assert_eq!(counts(std::slice::from_ref(&tree)), (Why::Open, 2, 1));
        keep(&tree, true).unwrap();
        assert_eq!(counts(&[]), (Why::Locked { ours: true, reason: OURS.into() }, 2, 1));
        keep(&tree, false).unwrap();
        lab.git("work", &["add", "-A"]);
        lab.git("work", &["commit", "-q", "-m", "all"]);
        assert_eq!(lab.counts("work"), (Why::Commits, 0, 2));
    }

    /// Ways to work in a folder that is on no branch, and how many commits they
    /// leave behind. `+a` commits a file, `go` goes to the base, `theirs` to
    /// somebody else's branch, `!` fails. The rest is what git is given.
    #[test]
    fn commits_left_behind_on_no_branch_are_counted() {
        let ways = [
            ("+a; +b; go", 2),
            ("+a; commit -q --amend -m better; go", 1),
            ("+a; go; checkout -q -; go", 1),
            ("+a; switch -q -c mine origin/main", 1),
            ("+a; switch -q --orphan mine; +b", 1),
            ("theirs; +a; go", 1),
            ("theirs; !rebase origin/main; solve; go", 2),
            ("theirs; !pull --rebase origin main; solve; go", 2),
            ("+b; rebase -q --onto origin/theirs HEAD~1; go", 1),
            ("merge -q -X ours origin/theirs; revert -m 1 HEAD; go", 2),
            ("commit -q --allow-empty -m Fast-forward; go", 1),
            ("+a; -c user.name=t\tt checkout -q origin/main", 1),
            ("+a; update-ref -m checkout:\tmoving\tto\tmain HEAD origin/main; reset -q --hard", 1), // not git's own words
            ("update-ref HEAD origin/theirs; go", 1), // how scripts commit: git has no word on it
            ("+a; rm -q a; stash push -q; go", 1),
            ("+a; rm -q a; stash push -q; +b; go", 2),
            ("+a; rm -q a; stash push -q; branch -q mine; go", 0),
            // Still, or again, checked out.
            ("+a", 0),
            ("+a; +b; bisect start HEAD HEAD~2; bisect reset", 0),
            // Thrown away.
            ("+a; reset -q --hard HEAD~1; go; checkout -q HEAD~1", 0),
            ("theirs; !rebase origin/main; rebase --abort; go", 0),
            ("+a; rm -q a; stash push -q; commit -q --amend -m better; branch -q mine; go", 0),
            // Not made here.
            ("theirs; go", 0),
            ("reset -q --hard origin/theirs; go", 0),
            ("checkout -q origin/theirs~1; merge -q origin/theirs; go", 0),
            ("checkout -q origin/theirs~1; merge -q -m unused origin/theirs; go", 0),
            ("checkout -q origin/theirs~1; pull -q origin theirs; go", 0),
            // On a branch that was deleted, from the first,
            ("switch -q -c mine; +a; go; branch -q -D mine", 0),
            ("switch -q -c mine; +a; switch -q --detach; go; branch -q -D mine", 0),
            ("switch -q -c mine; +a; +b; checkout -q HEAD~1; switch -q mine; +c; go; branch -q -D mine", 0),
            ("switch -q -c mine HEAD~1; +a; rebase -q origin/main; checkout -q ORIG_HEAD; go; branch -q -D mine", 0),
            ("switch -q -c mine HEAD~1; +a.txt; !pull --rebase origin main; rebase --abort; go; branch -q -D mine", 0),
            // or since later on.
            ("+a; switch -q -c mine; commit -q --amend -m better; go; branch -q -D mine", 0),
            ("+a; go; checkout -q -; switch -q -c mine; +b; go; branch -q -D mine", 0),
            ("+a; switch -q -c mine origin/main; merge -q --no-ff @{-1}; go; branch -q -D mine", 0),
            // In the log of a branch, which stays.
            ("+a; branch -q mine; branch -q -f mine origin/main; go", 0),
        ];
        let lab = Lab::new();
        lab.git("server", &["checkout", "-q", "-b", "theirs"]);
        for name in ["a.txt", "t.txt"] {
            lab.write(&format!("server/{name}"), "theirs\n");
            lab.commit("server", name);
        }
        lab.git("server", &["checkout", "-q", "main"]);
        lab.write("server/a.txt", "ours\n"); // theirs will not go onto that
        lab.commit("server", "the base goes on");
        lab.git("main", &["fetch", "-q"]);

        let commit = |folder: &str, name: &str| {
            lab.write(&format!("{folder}/{name}"), folder); // no two folders make the same commit
            lab.commit(folder, name);
        };
        for (n, (way, _)) in ways.iter().enumerate() {
            let folder = format!("w{n}");
            // It begins at a commit that no branch has in the end.
            lab.git("main", &["worktree", "add", "-q", "--detach", &format!("../{folder}"), "origin/theirs"]);
            for step in format!("go; {way}").replace("mine", &format!("mine{n}")).split("; ") {
                let args: Vec<&str> = step.trim_start_matches('!').split(' ').collect();
                match step {
                    "go" => drop(lab.git(&folder, &["checkout", "-q", "origin/main"])),
                    "theirs" => drop(lab.git(&folder, &["checkout", "-q", "origin/theirs"])),
                    "solve" => {
                        lab.write(&format!("{folder}/a.txt"), &folder);
                        lab.git(&folder, &["add", "-A"]);
                        lab.git(&folder, &["rebase", "--continue"]);
                    }
                    _ if step.starts_with('+') => commit(&folder, &step[1..]),
                    _ if step.starts_with('!') => assert!(!lab.try_git(&folder, &args).status.success(), "{way}"),
                    _ => drop(lab.git(&folder, &args)),
                }
            }
        }
        lab.git("server", &["branch", "-q", "-D", "theirs"]);
        lab.git("main", &["fetch", "-q", "--prune"]);
        let left = |n: usize| match lab.why(&format!("w{n}")) {
            (Verdict::Keep, Why::Left { count, tip }) => (count, tip),
            _ => (0, String::new()),
        };
        let found: Vec<_> = (0..ways.len()).map(left).collect();
        let counted: Vec<_> = ways.iter().zip(&found).map(|((way, _), (count, _))| (*way, *count)).collect();
        assert_eq!(counted, ways);
        for (n, (_, tip)) in found.iter().enumerate().filter(|(_, (count, _))| *count > 0) {
            lab.git(&format!("w{n}"), &["branch", &format!("found{n}"), tip]);
            assert_eq!(left(n).0, 0, "{}: a branch at {tip} saves them", ways[n].0);
        }
    }

    #[test]
    fn it_says_which_commits_were_left_behind() {
        let lab = Lab::new();
        let tree = lab.tree("work");
        let merged = (Verdict::Free, Why::Merged { base: origin_main() });
        let make = |name: &str| {
            lab.git("work", &["checkout", "-q", "--detach", "origin/main"]);
            lab.write(&format!("work/{name}"), name);
            lab.commit("work", name);
            lab.git("work", &["rev-parse", "--short=8", "HEAD"])
        };
        let (first, last) = (make("first"), make("last"));
        lab.git("work", &["checkout", "-q", "work"]);
        // One in the log that git has cleaned up since is no error.
        let log = lab.own("work").join("logs/HEAD");
        let gone = "1".repeat(40);
        let line = format!("{gone} {gone} t <t@example.com> 1 +0000\tcommit: long ago\n");
        fs::write(&log, line + &fs::read_to_string(&log).unwrap()).unwrap();
        assert_eq!(lab.why("work"), (Verdict::Keep, Why::Left { count: 2, tip: last.clone() }));
        let way = format!("이 폴더에서 git branch 새이름 {last} 로 브랜치를 만들어 두면 지울 수 있습니다.");
        lab.refuses(&tree, &[], &[], &format!("지우지 않았습니다. 어느 브랜치에도 없는 커밋이 2개 있습니다. {way}"));
        lab.git("work", &["branch", "새이름", &last]);
        assert_eq!(lab.why("work").1, Why::Left { count: 1, tip: first.clone() });
        lab.write("work/new.txt", "new");
        assert_eq!(lab.why("work").1, Why::Changes, "before that");
        fs::remove_file(lab.at("work/new.txt")).unwrap();
        lab.git("work", &["tag", "kept", &first]);
        assert_eq!(lab.why("work"), merged);
        // What was left is somebody else's, on top of one that was made here.
        let ours = make("ours");
        let theirs = lab.git("work", &["commit-tree", "-m", "theirs", "-p", "HEAD", "HEAD^{tree}"]);
        lab.git("work", &["merge", "-q", "--ff-only", &theirs]);
        lab.git("work", &["checkout", "-q", "work"]);
        assert_eq!(lab.why("work").1, Why::Left { count: 1, tip: ours.clone() });
        // git has dropped the line about ours: only that one, or all up to there.
        let lines = fs::read_to_string(&log).unwrap();
        let lines: Vec<&str> = lines.split_inclusive('\n').collect();
        let (before, after) = lines.split_at(lines.len() - 2);
        for still in [&before[..before.len() - 1], &[]] {
            fs::write(&log, [still, after].concat().concat()).unwrap();
            assert_eq!(lab.why("work").1, Why::Left { count: 1, tip: ours.clone() }, "{} lines before", still.len());
        }
    }

    #[test]
    fn changes_are_counted_whatever_the_settings() {
        let lab = Lab::new();
        lab.tree("work");
        lab.git("main", &["config", "status.showUntrackedFiles", "no"]);
        lab.git("main", &["config", "status.renames", "false"]);
        lab.git("work", &["mv", "a.txt", "한글 이름.txt"]);
        assert_eq!(lab.counts("work"), (Why::Changes, 1, 0), "a renamed file is one");
        // Renamed for git only from the working tree on: the old name follows here too.
        fs::rename(lab.at("work/src/b.txt"), lab.at("work/src/c.txt")).unwrap();
        lab.git("work", &["add", "-N", "src/c.txt"]);
        assert_eq!(lab.counts("work").1, 2);
        lab.write("work/fresh/one", "1");
        lab.write("work/fresh/two\nlines", "2");
        assert_eq!(lab.counts("work").1, 4, "each new file in a new folder");
    }

    #[test]
    fn a_branch_says_nothing_about_itself() {
        let lab = Lab::new();
        lab.tree("work");
        lab.write("work/new.txt", "new\n");
        lab.commit("work", "only here");
        assert_eq!(lab.judge("work", Some("work"), &[], LATER).1, Why::Commits);
        // Another local branch does.
        lab.git("main", &["branch", "other", "work"]);
        assert_eq!(lab.judge("work", Some("other"), &[], LATER).1, Why::Merged { base: "other".into() });
        // A tag by the same name is not the branch.
        lab.git("main", &["tag", "other", "main"]);
        assert_eq!(lab.judge("work", Some("heads/other"), &[], LATER).1, Why::Merged { base: "heads/other".into() });
    }

    #[test]
    fn commits_without_a_branch_are_only_here() {
        let lab = Lab::new();
        lab.git("main", &["worktree", "add", "-q", "--detach", "../loose"]);
        assert_eq!(lab.why("loose").1, Why::Merged { base: origin_main() });
        lab.write("loose/new.txt", "new\n");
        lab.commit("loose", "on no branch");
        assert_eq!(lab.why("loose"), (Verdict::Keep, Why::Commits));
        lab.write("server/new.txt", "new\n");
        lab.commit("server", "squashed");
        lab.git("main", &["fetch", "-q"]);
        assert_eq!(lab.why("loose"), (Verdict::Keep, Why::Commits), "nothing else leads to it");
        assert_eq!(lab.list().trees[0].branch, None);
        // Files of these names are not what git is asked about.
        lab.write("loose/HEAD", "");
        lab.commit("loose", "a file called HEAD");
        assert_eq!(lab.counts("loose"), (Why::Commits, 0, 2));
    }

    #[test]
    fn work_that_is_not_all_in_the_base_is_not_called_so() {
        let lab = Lab::new();
        lab.write("server/pic", "\0\u{1}first");
        lab.write("server/lock.json", "1\n2\n3\n");
        lab.write("server/run.sh", "1\n2\n3\n4\n5\n6\n7\n8\n");
        let submodule = |dir: &str, digit: &str| {
            fs::create_dir_all(lab.at(dir).join("lib")).unwrap();
            let entry = format!("160000,{},lib", digit.repeat(40));
            lab.git(dir, &["update-index", "--add", "--cacheinfo", &entry]);
        };
        submodule("server", "1");
        lab.commit("server", "more files");
        lab.git("main", &["pull", "-q"]);
        for name in ["pic", "lock", "mode", "gone", "apart", "module"] {
            lab.tree(name);
        }
        submodule("module", "2");
        lab.write("pic/pic", "\0\u{1}ours");
        lab.write("lock/lock.json", "1\n2\nours\n");
        lab.write("mode/run.sh", "1\ntwo\n3\n4\n5\n6\n7\n8\n");
        fs::remove_file(lab.at("gone/a.txt")).unwrap();
        lab.git("apart", &["checkout", "-q", "--orphan", "apart2"]);
        for name in ["pic", "lock", "mode", "gone", "apart", "module"] {
            lab.git(name, &["add", "-A"]);
            if name == "mode" {
                lab.git(name, &["update-index", "--chmod=+x", "run.sh"]);
            }
            lab.git(name, &["commit", "-q", "-m", "ours"]);
            lab.git(name, &["checkout", "-q", "."]);
        }

        lab.write("server/pic", "\0\u{1}theirs");
        lab.write("server/lock.json", "1\n2\ntheirs\n");
        lab.write("server/run.sh", "1\ntwo\n3\n4\n5\n6\n7\neight\n");
        submodule("server", "3");
        lab.commit("server", "theirs");
        lab.git("main", &["fetch", "-q"]);
        // A driver that always takes the other side, and leaves a trace.
        lab.write("lock/.gitattributes", "*.json merge=mine\n");
        lab.commit("lock", "attributes");
        lab.write("main/.git/info/attributes", "*.json merge=mine\n");
        lab.git("main", &["config", "merge.mine.driver", &format!("touch '{}'", lab.at("trace").display())]);
        for (name, count) in [("pic", 1), ("lock", 2), ("mode", 1), ("gone", 1), ("apart", 1), ("module", 1)] {
            assert_eq!(lab.counts(name), (Why::Commits, 0, count), "{name}");
        }
        assert!(!lab.at("trace").exists());
    }

    #[test]
    fn a_repository_may_have_any_name() {
        let lab = Lab::new();
        // Windows has no such names, nor any that end in a space.
        let name = if cfg!(windows) { "이 '저장소'" } else { "a:b \"c\" \\n\n이 '저장소' " };
        let work = if cfg!(windows) { "work" } else { "work " };
        lab.git("", &["clone", "-q", "server", name]);
        lab.git(name, &["worktree", "add", "-q", "-b", "work", &format!("../{work}")]);
        lab.write(&format!("{work}/a.txt"), "1\ntwo\n3\n4\n5\n6\n7\n8\n");
        lab.commit(work, "two");
        lab.write("server/a.txt", "1\ntwo\n3\n4\n5\n6\n7\neight\n");
        lab.commit("server", "two and eight");
        lab.git(name, &["fetch", "-q"]);
        let listing = lab.list();
        assert_eq!((&listing.repos[0].name, &listing.trees[0].why), (&name.into(), &Why::Content { base: origin_main() }));
        lab.remove(&lab.at(work), &[]).unwrap();
    }

    #[test]
    fn looking_changes_nothing() {
        let lab = Lab::new();
        for name in ["merged", "squashed", "changed", "here", "sparse"] {
            lab.tree(name);
        }
        lab.git("sparse", &["sparse-checkout", "set", "--sparse-index", "nothing"]);
        lab.write("squashed/a.txt", "1\ntwo\n3\n4\n5\n6\n7\n8\n");
        lab.commit("squashed", "two");
        lab.write("server/a.txt", "1\ntwo\n3\n4\n5\n6\n7\neight\n");
        lab.commit("server", "squashed, and more");
        lab.git("main", &["fetch", "-q"]);
        // Written again as it was: git would like to note that in the index.
        lab.write("merged/a.txt", &fs::read_to_string(lab.at("merged/a.txt")).unwrap());
        lab.write("merged/.env", "secret");
        lab.write("changed/a.txt", "changed");
        lab.write("here/a.txt", "here");
        lab.commit("here", "here");

        let before = state(&lab.0);
        let listing = lab.list();
        let kinds: Vec<_> = listing.trees.iter().map(|t| (t.name.as_str(), t.verdict, &t.why)).collect();
        assert_eq!(
            kinds,
            [
                ("changed", Verdict::Keep, &Why::Changes),
                ("here", Verdict::Keep, &Why::Commits),
                ("merged", Verdict::Check, &Why::Merged { base: origin_main() }),
                ("sparse", Verdict::Free, &Why::Merged { base: origin_main() }),
                ("squashed", Verdict::Free, &Why::Content { base: origin_main() }),
            ]
        );
        for tree in &listing.trees {
            contents(Path::new(&tree.path)).unwrap();
        }
        let after = state(&lab.0);
        let touched: Vec<_> = after.iter().filter(|(path, was)| before.get(*path) != Some(was)).collect();
        assert!(touched.is_empty() && before.len() == after.len(), "{touched:?}");
    }

    #[test]
    fn two_histories_that_merged_each_other_are_not_compared() {
        let lab = Lab::new();
        lab.tree("work");
        lab.git("work", &["mv", "src/b.txt", "kept.txt"]);
        lab.commit("work", "moved");
        lab.git("server", &["rm", "-q", "src/b.txt"]);
        lab.commit("server", "deleted");
        let ours = lab.git("work", &["rev-parse", "HEAD"]);
        lab.git("main", &["fetch", "-q"]);
        lab.git("work", &["push", "-q", "origin", "work"]);
        // Each takes the other in, and stays with what it did to that file.
        lab.git("work", &["merge", "-q", "-s", "ours", "-m", "theirs into ours", "origin/main"]);
        lab.git("server", &["merge", "-q", "-s", "ours", "-m", "ours into theirs", &ours]);
        lab.git("main", &["fetch", "-q"]);
        // Merging once more changes nothing, says git. Only one of them has the file.
        assert_eq!(lab.counts("work"), (Why::Commits, 0, 1));
    }

    #[test]
    #[cfg(unix)]
    fn the_last_change_is_the_latest_trace_of_one() {
        let lab = Lab::new();
        let tree = lab.tree("work");
        let own = lab.own("work");
        let log = |seconds: u64| {
            let line = format!("0 1 A > B <a@b> 5 +0000\tx\n1 2 t <t@example.com> {seconds} +0900\tcommit: a > 9999999999 +0000\n");
            fs::write(own.join("logs/HEAD"), line).unwrap();
        };
        let changed = || lab.look("work", None, &[], 0).changed_ms;
        let traces = [tree.clone(), own.join("HEAD"), own.join("COMMIT_EDITMSG"), own.join("ORIG_HEAD")];
        for trace in &traces[2..] {
            fs::write(trace, "").unwrap();
        }
        traces.iter().for_each(|trace| touch(trace, 1_000));
        log(7);
        assert_eq!(changed(), 7_000);
        for (i, trace) in traces.iter().enumerate() {
            touch(trace, 10_000 + i as u64);
            assert_eq!(changed(), 10_000 + i as u64, "{trace:?}");
        }
    }

    #[test]
    #[cfg(unix)]
    fn a_file_that_would_be_lost_is_a_trace_too() {
        let lab = Lab::new();
        let tree = lab.tree("work");
        for name in [".env", "ign/db/data.db", "ign/db/old.db", "node_modules/x.js"] {
            lab.write(&format!("work/{name}"), "x");
        }
        // A commit an hour and a half ago, and nothing since.
        let (now, minute) = (now_ms(), 60_000);
        let long_ago = now - 90 * minute;
        let log = format!("0 1 t <t@example.com> {} +0000\n", long_ago / 1000);
        fs::write(lab.own("work").join("logs/HEAD"), log).unwrap();
        lab.age("work", long_ago);
        let agreed = lab.lost("work");
        let listed = || {
            let listing = list(&[page_text(&lab.0)], &HashMap::new(), &[], now).unwrap();
            (listing.trees[0].verdict, listing.trees[0].why.clone(), listing.trees[0].changed_ms)
        };
        let quiet = (Verdict::Check, Why::Merged { base: origin_main() }, long_ago);
        assert_eq!(listed(), quiet);

        let recent = "지우지 않았습니다. 5분 전에 바뀐 폴더입니다. 1시간 동안 바뀌지 않으면 지울 수 있습니다.";
        // The last is a folder that a file has gone from.
        for name in [".env", "ign/db/data.db", "ign/db"] {
            touch(&tree.join(name), now - 5 * minute);
            assert_eq!(listed(), (Verdict::Keep, Why::Recent { minutes: 5 }, now - 5 * minute), "{name}");
            let said = remove(&tree, Some("origin/main"), agreed.clone(), Vec::new, now);
            assert_eq!(said.unwrap_err(), recent, "{name}");
            touch(&tree.join(name), long_ago);
        }
        // Nobody misses these.
        touch(&tree.join("node_modules/x.js"), now);
        assert_eq!(listed(), quiet);
        // A change is one, whatever it was made with.
        lab.write("work/a.txt", "changed");
        touch(&tree.join("a.txt"), now - 5 * minute);
        assert_eq!(listed(), (Verdict::Keep, Why::Recent { minutes: 5 }, now - 5 * minute));
        touch(&tree.join("a.txt"), now - 60 * minute);
        assert_eq!(listed(), (Verdict::Keep, Why::Changes, now - 60 * minute));
    }

    #[test]
    fn looking_fetches_nothing() {
        let lab = Lab::new();
        lab.git("server", &["config", "uploadpack.allowFilter", "true"]);
        let url = format!("file://{}", lab.at("server").display());
        lab.git("", &["clone", "-q", "--filter=blob:none", &url, "part"]);
        lab.git("part", &["worktree", "add", "-q", "-b", "half", "../half"]);
        lab.write("half/a.txt", "1\ntwo\n3\n4\n5\n6\n7\n8\n");
        lab.commit("half", "two");
        // To compare the two, git needs a file that is only on the server.
        lab.write("server/a.txt", "1\ntwo\n3\n4\n5\n6\n7\neight\n");
        lab.commit("server", "two and eight");
        lab.git("part", &["fetch", "-q"]);
        let before = state(&lab.0);
        assert_eq!(lab.counts("half"), (Why::Commits, 0, 1));
        assert!(state(&lab.0) == before);
    }

    #[test]
    fn what_git_cannot_tell_is_kept() {
        let lab = Lab::new();
        // Without its `.git`, git would take this one for a part of `main`.
        lab.git("main", &["worktree", "add", "-q", "-b", "cut", "ign/cut"]);
        fs::remove_file(lab.at("main/ign/cut/.git")).unwrap();
        lab.unknown("cut");
        // Another repository is there now.
        fs::remove_dir_all(lab.tree("replaced")).unwrap();
        lab.git("", &["clone", "-q", "server", "replaced"]);
        lab.unknown("replaced");
        // git would empty it and then fail at the link.
        fs::rename(lab.tree("moved"), lab.at("elsewhere")).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(lab.at("elsewhere"), lab.at("moved")).unwrap();
        #[cfg(unix)]
        lab.unknown("elsewhere");

        lab.tree("broken");
        fs::write(lab.own("broken").join("index"), "not an index, but long enough to be taken for one").unwrap();
        assert!(lab.unknown("broken").contains("index"));

        // There is no `logs/HEAD` to see what was left behind.
        lab.tree("newer");
        fs::create_dir(lab.own("newer").join("reftable")).unwrap();
        assert_eq!(lab.unknown("newer"), "이 저장소의 기록 방식(reftable)은 아직 읽지 못합니다");

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            lab.tree("shut");
            lab.write("shut/hidden/file", "x");
            let ignored = lab.tree("shut2");
            lab.write("shut2/ign/file", "x");
            lab.write("shut2/new.txt", "x");
            let modes = |mode| {
                for path in ["shut/hidden", "shut2/ign"] {
                    fs::set_permissions(lab.at(path), fs::Permissions::from_mode(mode)).unwrap();
                }
            };
            modes(0o000);
            // git warns, and ends as if all were well.
            let (error, count) = (lab.unknown("shut"), status(&lab.at("shut")));
            // Here it does not even warn. It has counted the changes.
            let (error2, count2) = (lab.unknown("shut2"), lab.list().trees.iter().find(|t| t.name == "shut2").unwrap().changes);
            let shown = contents(&ignored);
            modes(0o755);
            assert!(error.contains("hidden"), "{error}");
            assert!(count.is_err(), "{count:?}");
            assert!(error2.contains("shut2/ign"), "{error2}");
            assert_eq!(count2, 1);
            assert_eq!(shown.unwrap_err(), format!("폴더 안을 살펴보지 못해 지울 수 없습니다: {error2}"));
        }

        let cut = Ran { code: Some(0), out: b"all but the end".to_vec(), cut: true, err: String::new() };
        assert!(answer(cut).is_err());
        assert_eq!(complaint("warning: a\nfatal: b\n\nadvice"), "fatal: b");
    }

    #[test]
    fn every_work_folder_on_the_disk_is_found_once() {
        let lab = Lab::new();
        lab.git("main", &["worktree", "add", "-q", "-b", "odd", "../이름에 '공백'\n과 줄바꿈"]);
        lab.git("main", &["worktree", "add", "-q", "-b", "in", ".worktrees/in"]);
        fs::remove_dir_all(lab.tree("deleted")).unwrap();
        // Its folder went to another repository, which lists it.
        lab.git("", &["clone", "-q", "server", "deep/1/2/3/4"]);
        fs::remove_dir_all(lab.tree("taken")).unwrap();
        lab.git("deep/1/2/3/4", &["worktree", "add", "-q", "-b", "taken", "../../../../../taken"]);
        // Not looked into, but another folder of the repository leads there.
        lab.git("deep/1/2/3/4", &["worktree", "add", "-q", "-b", "out", "../../../../../.hidden/out"]);
        // Too deep, hidden, and other people's code.
        for skipped in ["deep/1/2/3/4/5", ".hidden/repo", "node_modules/repo"] {
            lab.git("", &["clone", "-q", "server", skipped]);
            lab.git(skipped, &["worktree", "add", "-q", "-b", "x", "x"]);
        }

        let root = page_text(&lab.0);
        let roots = [root.clone(), format!("{root}/main"), format!("{root}/nowhere"), "not a path".into()];
        let listing = list(&roots, &HashMap::new(), &[], now_ms() + LATER).unwrap();
        let paths = |all: &[&str]| all.iter().map(|p| format!("{root}/{p}")).collect::<Vec<_>>();
        // `server` has no work folders.
        let repos: Vec<_> = listing.repos.iter().map(|r| r.path.clone()).collect();
        assert_eq!(repos, paths(&["deep/1/2/3/4", "main"]));
        let trees: Vec<_> = listing.trees.iter().map(|t| t.path.clone()).collect();
        assert_eq!(trees, paths(&[".hidden/out", "taken", "main/.worktrees/in", "이름에 '공백'\n과 줄바꿈"]));
        assert_eq!(listing.repos[1].name, "main");
        assert_eq!((listing.trees[2].name.as_str(), listing.trees[2].repo.as_str()), ("in", repos[1].as_str()));
        assert_eq!(list(&[], &HashMap::new(), &[], 0).unwrap().trees.len(), 0);

        // As the page reads it.
        let page = serde_json::to_value(&listing.trees[2]).unwrap();
        let expected = serde_json::json!({
            "path": trees[2], "name": "in", "repo": repos[1], "branch": "in", "verdict": "free",
            "why": { "kind": "merged", "base": "origin/main" }, "changes": 0, "commits": 0,
            "changed_ms": listing.trees[2].changed_ms,
        });
        assert_eq!(page, expected);
        assert_eq!(serde_json::to_value(Why::Changes).unwrap(), serde_json::json!({ "kind": "changes" }));
        let left = Why::Left { count: 2, tip: "1a2b3c4d".into() };
        let expected = serde_json::json!({ "kind": "left", "count": 2, "tip": "1a2b3c4d" });
        assert_eq!(serde_json::to_value(left).unwrap(), expected);
    }

    #[test]
    fn a_repository_git_does_not_read_is_shown_all_the_same() {
        let lab = Lab::new();
        lab.git("main", &["worktree", "add", "-q", "-b", "work", ".worktrees/work"]);
        fs::remove_dir_all(lab.tree("deleted")).unwrap();
        let config = fs::read_to_string(lab.at("main/.git/config")).unwrap();
        lab.write("main/.git/config", "[core\n");
        let listing = lab.list();
        lab.write("main/.git/config", &config);
        assert_eq!((listing.repos[0].name.as_str(), &listing.repos[0].base), ("main", &None));
        let [tree] = &listing.trees[..] else { panic!("{listing:?}") };
        assert_eq!((tree.name.as_str(), &tree.repo), ("work", &listing.repos[0].path));
        assert!(matches!(&tree.why, Why::Unknown { error } if error.contains("config")), "{listing:?}");
    }

    #[test]
    fn the_base_is_chosen_or_guessed() {
        let lab = Lab::new();
        lab.tree("work");
        lab.git("server", &["branch", "develop"]);
        lab.git("server", &["branch", "gone"]);
        lab.git("main", &["fetch", "-q"]);
        let base = |chosen: Option<&str>| {
            let (repo, _) = work_folder(&lab.at("work")).unwrap();
            repo.base(chosen.map(String::from).as_ref()).map(|b| b.short.clone())
        };
        let is = |name: &str| Some(name.to_string());
        assert_eq!(base(None), is("origin/main"), "what the main folder has out follows it");
        assert_eq!(base(Some("work")), is("work"));
        assert_eq!(base(Some("deleted")), is("origin/main"));
        // Not anything git can make a commit of.
        assert_eq!(base(Some("HEAD")), is("origin/main"));
        lab.git("main", &["checkout", "-q", "-b", "mine", "--track", "origin/gone"]);
        assert_eq!(base(None), is("origin/gone"));
        lab.git("main", &["update-ref", "-d", "refs/remotes/origin/gone"]);
        assert_eq!(base(None), is("origin/main"), "origin/HEAD");
        lab.git("main", &["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/develop"]);
        assert_eq!(base(None), is("origin/develop"));
        lab.git("main", &["symbolic-ref", "-d", "refs/remotes/origin/HEAD"]);
        assert_eq!(base(None), is("origin/main"));
        lab.git("main", &["remote", "remove", "origin"]);
        assert_eq!(base(None), is("main"));
        lab.git("main", &["branch", "-m", "main", "trunk"]);
        assert_eq!(base(None), None);
        assert_eq!(lab.counts("work"), (Why::Commits, 0, 1), "it is nowhere else");
    }

    #[test]
    fn the_base_is_among_the_branches_to_choose_from() {
        let lab = Lab::new();
        lab.tree("work");
        for i in 0..50 {
            // One second apart: `b49` is the most recent.
            let date = format!("GIT_COMMITTER_DATE=@{} +0000", 2_000_000_000 + i);
            let tree = lab.git("server", &["rev-parse", "HEAD^{tree}"]);
            let out = git(&lab.at("server"))
                .envs(date.split_once('='))
                .args(["-c", "user.name=t", "-c", "user.email=t@example.com", "commit-tree", "-m", "x", &tree])
                .output()
                .unwrap();
            lab.git("server", &["branch", &format!("b{i}"), String::from_utf8_lossy(&out.stdout).trim()]);
        }
        lab.git("main", &["fetch", "-q"]);
        let choices = |base: &str| {
            let (repo, _) = work_folder(&lab.at("work")).unwrap();
            repo.choices(repo.branch_called(base))
        };
        let some = choices("origin/main");
        assert_eq!(some.len(), MAX_BRANCHES);
        assert_eq!((some[0].as_str(), some[38].as_str(), some[39].as_str()), ("origin/b49", "origin/b11", "origin/main"));
        // On the server too, unless it is the base.
        assert!(!choices("origin/b49").contains(&"main".into()));
        assert!(choices("main").contains(&"main".into()));
        assert!(choices("work").contains(&"work".into()));
        assert!(some.iter().all(|b| !b.ends_with("HEAD") && b != "origin"));
    }

    fn paths(all: &[Loose]) -> Vec<&str> {
        all.iter().map(|l| l.path.as_str()).collect()
    }

    #[test]
    fn what_tools_make_again_goes_by_known_names() {
        let lab = Lab::new();
        lab.write("server/app/main.rs", "");
        lab.commit("server", "app");
        lab.git("main", &["pull", "-q"]);
        lab.tree("work");
        for name in [
            ".env",
            "node_modules/x/index.js",
            "app/node_modules/y.js",
            "app/__pycache__/m.pyc",
            "src/m.pyc",
            "src/x.log",
            "src/build",
            "ign/data.db",
            "ign/node_modules/z.js",
            "target/debug/app",
            "target/x86_64-pc-windows-gnu/release/app.exe",
            "target/a-b-c/notes",
            "target/perf/run.py",
            "target/CACHEDIR.TAG",
            "target/notes.txt",
            "app/target/doc/index.html",
            "app/target/classes/A.class",
            "한글 폴더/줄\n바꿈.log",
        ] {
            lab.write(&format!("work/{name}"), "x");
        }
        fs::create_dir_all(lab.at("work/ign/empty")).unwrap();
        lab.write("main/.git/info/exclude", "*.pyc\n.env\n__pycache__/\n/src/build\n");
        let found = contents(&lab.at("work")).unwrap();
        assert_eq!(
            paths(&found.lost),
            [
                ".env",
                "app/target/classes/",
                "ign/",
                "src/build",
                "src/x.log",
                "target/a-b-c/",
                "target/notes.txt",
                "target/perf/",
                "한글 폴더/줄\n바꿈.log",
            ]
        );
        assert_eq!(
            paths(&found.rebuilt),
            [
                "app/__pycache__/",
                "app/node_modules/",
                "app/target/doc/",
                "node_modules/",
                "src/m.pyc",
                "target/CACHEDIR.TAG",
                "target/debug/",
                "target/x86_64-pc-windows-gnu/",
            ]
        );
    }

    #[test]
    fn a_file_of_the_persons_in_a_folder_with_a_tools_name_is_theirs() {
        let lab = Lab::new();
        // Some of what is in these is committed, ignored or not.
        let folders = ["build", "app/dist", "venv", "node_modules", "target/debug", "app/target/release"];
        for folder in folders {
            lab.write(&format!("server/{folder}/kept.txt"), "x");
        }
        lab.git("server", &["add", "-A", "-f"]);
        lab.git("server", &["commit", "-q", "-m", "with folders"]);
        lab.git("main", &["pull", "-q"]);
        lab.write("main/.git/info/exclude", "*.pyc\n/build/\n.env*\n");
        lab.tree("work");
        let mut expected = Vec::new();
        for folder in folders {
            lab.write(&format!("work/{folder}/.env"), "secret");
            lab.write(&format!("work/{folder}/m.pyc"), "x");
            expected.push(format!("{folder}/.env"));
        }
        // Nothing in this one is, but no rule is about the folder.
        lab.write("work/coverage/.env.test", "secret");
        expected.push("coverage/.env.test".into());
        expected.sort();
        assert_eq!(paths(&lab.lost("work")), expected);
        assert_eq!(lab.why("work"), (Verdict::Check, Why::Merged { base: origin_main() }));
        lab.refuses(&lab.at("work"), &[], &[], "다시 확인해 주세요");
    }

    #[test]
    fn a_folder_may_say_itself_that_all_of_it_is_ignored() {
        let lab = Lab::new();
        lab.tree("work");
        for (name, text) in [
            (".pytest_cache/.gitignore", "# Created by pytest automatically.\n*\n"),
            (".pytest_cache/v/cache", "x"),
            ("src/.venv/.gitignore", "*"),
            ("src/.venv/bin/python", "x"),
            ("src/node_modules/.gitignore", "*"),
            ("src/node_modules/x.js", "x"),
            // Not a name we know, and one that people use as well.
            ("notes/.gitignore", "*"),
            ("notes/a/b.txt", "x"),
            ("src/build/.gitignore", "*"),
            ("src/build/a/b.txt", "x"),
            // Not about all of it.
            ("coverage/.gitignore", ".*"),
            ("coverage/.env.test", "secret"),
            // Not all of it is ignored.
            ("dist/.gitignore", "*"),
            ("dist/.env", "secret"),
            ("dist/kept.txt", "x"),
        ] {
            lab.write(&format!("work/{name}"), text);
        }
        lab.git("work", &["add", "-f", "dist/kept.txt"]);
        let found = contents(&lab.at("work")).unwrap();
        assert_eq!(paths(&found.rebuilt), [".pytest_cache/", "src/.venv/", "src/node_modules/"]);
        let lost = ["coverage/.env.test", "coverage/.gitignore", "dist/.env", "dist/.gitignore", "notes/", "src/build/"];
        assert_eq!(paths(&found.lost), lost);

        // Also when the rule about the folder is outside it.
        lab.tree("other");
        lab.write("main/.git/info/exclude", "build/\ncoverage/\ndist/\n");
        for name in ["build/.gitignore", "coverage/.gitignore", "dist/app.js"] {
            lab.write(&format!("other/{name}"), "x");
        }
        let found = contents(&lab.at("other")).unwrap();
        assert_eq!((paths(&found.rebuilt), paths(&found.lost)), (vec!["dist/"], vec!["build/", "coverage/"]));
    }

    #[test]
    #[cfg(target_os = "linux")]
    fn two_names_that_are_no_text_stay_two() {
        use std::os::unix::ffi::OsStrExt;
        let lab = Lab::new();
        let tree = lab.tree("work");
        let name = |bytes: &[u8]| tree.join("src").join(std::ffi::OsStr::from_bytes(bytes));
        // 가 and 각, as Windows once wrote them.
        fs::write(name(b"\xb0\xa1.hwp"), "committed").unwrap();
        lab.commit("work", "a file from a zip");
        lab.git("work", &["push", "-q", "origin", "work"]);
        lab.write("main/.git/info/exclude", "*.hwp\n");
        fs::write(name(b"\xb0\xa2.hwp"), "only here").unwrap();
        let lost = lab.lost("work");
        assert_eq!((paths(&lost), lost[0].files), (vec!["src/\\xB0\\xA2.hwp"], 1));
        let judged = lab.look("work", None, &[], LATER);
        assert_eq!((judged.verdict, judged.lost), (Verdict::Check, vec!["src/\\xB0\\xA2.hwp".into()]));
        lab.remove(&tree, &lost).unwrap();
    }

    #[test]
    fn nothing_git_keeps_quiet_about_is_left_out() {
        let lab = Lab::new();
        lab.git("", &["clone", "-q", "server", "lib"]);
        lab.git("server", &["-c", "protocol.file.allow=always", "submodule", "--quiet", "add", "../lib", "dist"]);
        lab.commit("server", "submodule");
        lab.git("main", &["pull", "-q"]);
        let tree = lab.tree("work");
        assert_eq!(lab.why("work"), (Verdict::Free, Why::Merged { base: origin_main() }), "its folder is empty");

        // Told not to look at them.
        lab.git("work", &["update-index", "--assume-unchanged", "a.txt"]);
        lab.git("work", &["update-index", "--skip-worktree", "src/b.txt", ".gitmodules"]);
        lab.write("work/a.txt", "changed");
        lab.write("work/src/b.txt", "changed");
        fs::remove_file(lab.at("work/.gitmodules")).unwrap();
        // A submodule that is not checked out. By its name it could be a tool's,
        // but git does not say that it ignores it.
        lab.write("work/dist/deep/mine.txt", "mine");
        #[cfg(unix)]
        let _socket = std::os::unix::net::UnixListener::bind(tree.join("ign.sock")).unwrap();

        assert_eq!(status(&tree), Ok(Default::default()), "git has nothing to say");
        let mut expected = vec!["a.txt", "dist/", "ign.sock", "src/b.txt"];
        expected.retain(|name| cfg!(unix) || *name != "ign.sock");
        assert_eq!(paths(&lab.lost("work")), expected);
        assert_eq!(lab.why("work"), (Verdict::Check, Why::Merged { base: origin_main() }));
    }

    #[test]
    fn another_repository_does_not_go_with_the_folder() {
        let lab = Lab::new();
        let tree = lab.tree("work");
        lab.tree("beside");
        let kept = |at: &str| {
            let why = format!("지울 수 없습니다. 안에 다른 git 저장소가 있습니다: {at}. 먼저 옮기거나 지워 주세요.");
            assert_eq!(contents(&tree).unwrap_err(), why);
            lab.refuses(&tree, &[], &[], &why);
            fs::remove_dir_all(tree.join(at.split('/').next().unwrap())).unwrap();
        };
        // In a folder that would have been shown, and in one that tools make.
        lab.git("", &["clone", "-q", "server", "work/ign/theirs"]);
        kept("ign/theirs");
        lab.git("server", &["worktree", "add", "-q", "-b", "side", "../work/node_modules/side"]);
        kept("node_modules/side");
        // One that git does not mention: it is around tracked files.
        lab.git("work/src", &["init", "-q", "."]);
        assert_eq!(status(&tree), Ok(Default::default()));
        kept("src");
        lab.git("work", &["checkout", "-q", "."]);
        // All of them at once, or how many more.
        for name in ["c", "a", "b/deep"] {
            lab.git("", &["init", "-q", &format!("work/ign/{name}")]);
        }
        let named = |names: &str| assert!(contents(&tree).unwrap_err().contains(&format!("있습니다: {names}. 먼저")));
        named("ign/a, ign/b/deep, ign/c");
        for name in ["d", "e"] {
            lab.git("", &["init", "-q", &format!("work/ign/{name}")]);
        }
        named("ign/a, ign/b/deep, ign/c 외 2개");
        fs::remove_dir_all(tree.join("ign")).unwrap();
        lab.remove(&tree, &lab.lost("work")).unwrap();
    }

    #[test]
    #[cfg(unix)]
    fn sizes_are_what_the_disk_gets_back() {
        let lab = Lab::new();
        let tree = lab.tree("work");
        let big = "x".repeat(100_000);
        let size = |name: &str| on_disk(&lab.at(name).symlink_metadata().unwrap()).0;
        let bytes = |all: &[Loose], name: &str| all.iter().find(|l| l.path == name).unwrap().bytes;
        let empty = contents(&tree).unwrap().freed;
        let tracked = ["work/a.txt", "work/src/b.txt", "work/.gitignore", "work/.git"];
        assert_eq!(empty, tracked.iter().map(|name| size(name)).sum::<u64>());

        lab.write("work/ign/one", &big);
        lab.write("work/node_modules/own", &big);
        lab.write("store/shared", &big);
        // One with a name elsewhere, one with both names in here, a way out.
        fs::hard_link(lab.at("store/shared"), tree.join("node_modules/shared")).unwrap();
        fs::hard_link(tree.join("node_modules/own"), tree.join("node_modules/own2")).unwrap();
        std::os::unix::fs::symlink(lab.at("store"), tree.join("ign/store")).unwrap();
        let found = contents(&tree).unwrap();
        assert!(size("work/ign/one") >= 100_000);
        assert_eq!(bytes(&found.lost, "ign/"), size("work/ign/one") + size("work/ign/store"));
        assert_eq!(bytes(&found.rebuilt, "node_modules/"), size("work/node_modules/own"));
        assert_eq!(found.freed, empty + bytes(&found.lost, "ign/") + bytes(&found.rebuilt, "node_modules/"));

        // Its other name goes: the last one is worth it all.
        fs::remove_file(lab.at("store/shared")).unwrap();
        assert_eq!(contents(&tree).unwrap().freed, found.freed + size("work/node_modules/shared"));

        // How many there are, and when the last of them changed.
        fs::remove_file(tree.join("ign/store")).unwrap();
        lab.write("work/ign/deep/two", "x");
        lab.write("work/.env", "x");
        lab.age("work", 5_000);
        touch(&tree.join("ign/deep/two"), 7_000);
        let lost = lab.lost("work");
        let told: Vec<_> = lost.iter().map(|l| (l.path.as_str(), l.files, l.changed_ms)).collect();
        assert_eq!(told, [(".env", 1, 5_000), ("ign/", 2, 7_000)]);
        let page = serde_json::json!({ "path": ".env", "bytes": size("work/.env"), "files": 1, "changed_ms": 5_000 });
        assert_eq!(serde_json::to_value(&lost[0]).unwrap(), page);
        assert_eq!(serde_json::from_value::<Loose>(page).unwrap(), lost[0]);
    }

    impl Lab {
        fn lost(&self, name: &str) -> Vec<Loose> {
            contents(&self.at(name)).unwrap().lost
        }

        /// As if nobody had touched the folder for two hours.
        fn remove(&self, path: &Path, agreed: &[Loose]) -> Result<(), String> {
            self.remove_from(path, agreed, &[])
        }

        fn remove_from(&self, path: &Path, agreed: &[Loose], open: &[PathBuf]) -> Result<(), String> {
            remove(path, Some("origin/main"), agreed.to_vec(), || open.to_vec(), now_ms() + LATER)
        }

        fn refuses(&self, path: &Path, agreed: &[Loose], open: &[PathBuf], why: &str) {
            let before = state(&self.0);
            let said = self.remove_from(path, agreed, open).unwrap_err();
            assert!(said.contains(why), "{said}");
            assert!(state(&self.0) == before, "{path:?}: {said}");
        }
    }

    #[test]
    fn removing_takes_the_folder_and_leaves_the_rest() {
        let lab = Lab::new();
        lab.git("main", &["worktree", "add", "-q", "-b", "work", "../-일 '하는' 폴더"]);
        let tree = lab.at("-일 '하는' 폴더");
        let other = lab.tree("other");
        lab.write("-일 '하는' 폴더/new.txt", "new");
        lab.commit("-일 '하는' 폴더", "work");
        lab.git("-일 '하는' 폴더", &["push", "-q", "origin", "work"]);
        let commit = lab.git("main", &["rev-parse", "work"]);
        lab.write("-일 '하는' 폴더/.env", "secret");
        lab.write("-일 '하는' 폴더/node_modules/x.js", "x");
        lab.write("store/precious", "outside");
        #[cfg(unix)]
        std::os::unix::fs::symlink(lab.at("store"), tree.join("node_modules/store")).unwrap();
        let (store, others) = (state(&lab.at("store")), state(&other));

        lab.remove(&tree, &lab.lost("-일 '하는' 폴더")).unwrap();
        assert!(!tree.exists());
        assert_eq!((state(&lab.at("store")), state(&other)), (store, others));
        assert_eq!(lab.git("main", &["rev-parse", "work"]), commit, "the branch and its commit");
        lab.git("main", &["worktree", "add", "-q", "../again", "work"]);
        assert_eq!(fs::read_to_string(lab.at("again/new.txt")).unwrap(), "new");
        assert_eq!(lab.list().trees.len(), 2);

        // The same when the main one is bare.
        lab.git("", &["clone", "-q", "--bare", "server", "bare.git"]);
        lab.git("bare.git", &["worktree", "add", "-q", "-b", "side", "../side"]);
        remove(&lab.at("side"), Some("main"), vec![], Vec::new, now_ms() + LATER).unwrap();
        assert!(!lab.at("side").exists());
    }

    #[test]
    fn only_a_work_folder_spelled_as_listed_is_removed() {
        let lab = Lab::new();
        let tree = lab.tree("work");
        lab.git("", &["clone", "-q", "server", "alone"]);
        let none = "작업 폴더가 아닙니다";
        lab.refuses(&lab.at("main"), &[], &[], none);
        lab.refuses(&lab.at("alone"), &[], &[], none);
        lab.refuses(&lab.0, &[], &[], none);
        lab.refuses(&tree.join("src"), &[], &[], none);
        lab.refuses(&tree.join("a.txt"), &[], &[], none);
        lab.refuses(&lab.at("nowhere"), &[], &[], none);
        lab.refuses(Path::new(""), &[], &[], none);
        lab.refuses(Path::new("/"), &[], &[], none);
        let main = lab.at("main");
        let shown = format!("폴더 안을 살펴보지 못해 지울 수 없습니다: {none}: {}", main.display());
        assert_eq!(contents(&main).unwrap_err(), shown);
        // Ways around: they lead to the work folder, or would to the main one.
        lab.refuses(&lab.at("main/../work"), &[], &[], none);
        lab.refuses(&lab.at("work/../main"), &[], &[], none);
        #[cfg(unix)]
        {
            let link = |to: &str, at: &str| std::os::unix::fs::symlink(lab.at(to), lab.at(at)).unwrap();
            link("work", "short");
            link("main", "to-main");
            link("", "up");
            lab.refuses(&lab.at("short"), &[], &[], none);
            lab.refuses(&lab.at("up/work"), &[], &[], none);
            lab.refuses(&lab.at("to-main"), &[], &[], none);
        }
        // A copy says it is the work folder it was copied from.
        fs::create_dir_all(lab.at("copy")).unwrap();
        fs::copy(tree.join(".git"), lab.at("copy/.git")).unwrap();
        lab.write("copy/mine.txt", "mine");
        lab.refuses(&lab.at("copy"), &[], &[], none);
        lab.remove(&tree, &[]).unwrap();

        // The repository itself was put into one of its work folders.
        let around = lab.tree("around");
        fs::create_dir(around.join("ign")).unwrap();
        fs::rename(lab.at("main"), around.join("ign/main")).unwrap();
        lab.git("around/ign/main", &["worktree", "repair", "../.."]);
        lab.refuses(&around, &[], &[], "안에 다른 git 저장소가 있습니다: ign/main");
    }

    #[test]
    fn what_changed_since_the_person_looked_stops_it() {
        let lab = Lab::new();
        let tree = lab.tree("work");
        lab.write("work/.env", "secret");
        lab.write("work/ign/data.db", "one");
        let agreed = lab.lost("work");
        let stops = || lab.refuses(&tree, &agreed, &[], "그사이 git에 없는 파일이 바뀌었습니다. 다시 확인해 주세요.");
        lab.write("work/x.log", "new since");
        stops();
        fs::remove_file(tree.join("x.log")).unwrap();
        // It had the name all the time.
        lab.write("work/.env", "another");
        stops();
        lab.write("work/.env", "secret");
        stops();
        // The names on the list are the same.
        let agreed = lab.lost("work");
        let stops = |agreed: &[Loose]| lab.refuses(&tree, agreed, &[], "그사이 git에 없는 파일이 바뀌었습니다");
        lab.write("work/ign/new.db", "new since");
        stops(&agreed);
        fs::remove_file(tree.join("ign/new.db")).unwrap();
        stops(&agreed);
        let agreed = lab.lost("work");
        lab.write("work/ign/data.db", "two");
        stops(&agreed);
        let agreed = lab.lost("work");
        stops(&agreed[1..]);
        let changes: [fn(&mut Loose); 4] =
            [|l| l.bytes += 1, |l| l.files += 1, |l| l.changed_ms -= 1, |l| l.path.push('/')];
        for change in changes {
            let mut other = agreed.clone();
            change(&mut other[1]);
            stops(&other);
        }
        // Meanwhile, when all of the folder has been gone through: a file comes,
        // and a tab is opened there.
        let meanwhile = |open: &dyn Fn() -> Vec<PathBuf>| {
            remove(&tree, Some("origin/main"), agreed.clone(), open, now_ms() + LATER).unwrap_err()
        };
        let said = meanwhile(&|| {
            lab.write("work/x.log", "moved here");
            vec![]
        });
        assert!(said.contains("그사이 git에 없는 파일이 바뀌었습니다"), "{said}");
        fs::remove_file(tree.join("x.log")).unwrap();
        let modules = lab.own("work").join("modules");
        let said = meanwhile(&|| {
            fs::create_dir(&modules).unwrap(); // `contents` refuses from here on
            vec![tree.clone()]
        });
        assert!(said.contains("이 폴더에서 연 탭이 있습니다"), "{said}");
        fs::remove_dir(&modules).unwrap();
        lab.remove(&tree, &lab.lost("work")).unwrap();
    }

    #[test]
    fn it_says_why_it_was_not_removed_and_what_to_do() {
        let lab = Lab::new();
        let tree = lab.tree("work");
        lab.write("work/.env", "secret");
        let agreed = lab.lost("work");
        let says = |open: &[PathBuf], why: &str| lab.refuses(&tree, &agreed, open, &format!("지우지 않았습니다. {why}"));
        says(&[tree.join("src")], "이 폴더에서 연 탭이 있습니다. 탭을 닫고 다시 지우세요.");
        let soon = |minutes: u64| {
            let now = lab.look("work", None, &[], 0).changed_ms + minutes * 60_000;
            remove(&tree, Some("origin/main"), agreed.clone(), Vec::new, now).unwrap_err()
        };
        let wait = "바뀐 폴더입니다. 1시간 동안 바뀌지 않으면 지울 수 있습니다.";
        assert_eq!(soon(0), format!("지우지 않았습니다. 방금 {wait}"));
        assert_eq!(soon(20), format!("지우지 않았습니다. 20분 전에 {wait}"));

        lab.write("work/new.txt", "new");
        says(&[], "커밋하지 않은 변경이 1개 있습니다. 커밋하거나 되돌린 뒤 다시 지우세요.");
        lab.commit("work", "only here");
        says(&[], "이 컴퓨터에만 있는 커밋이 1개 있습니다. 서버에 올린 뒤 다시 지우세요.");
        lab.git("work", &["reset", "-q", "--hard", "HEAD~1"]);
        fs::write(lab.own("work").join("BISECT_LOG"), "").unwrap();
        says(&[], "bisect 하는 중입니다");
        fs::remove_file(lab.own("work").join("BISECT_LOG")).unwrap();
        for (reason, said) in [("", "잠겨 있습니다"), ("백업 중", "잠겨 있습니다: 백업 중"), (OURS, "늘 남겨 두기로")] {
            lab.git("main", &["worktree", "lock", "--reason", reason, "../work"]);
            says(&[], said);
            lab.git("main", &["worktree", "unlock", "../work"]);
        }
        let index = fs::read(lab.own("work").join("index")).unwrap();
        fs::write(lab.own("work").join("index"), "broken").unwrap();
        lab.refuses(&tree, &agreed, &[], "폴더 안을 살펴보지 못해 지울 수 없습니다: ");
        fs::write(lab.own("work").join("index"), index).unwrap();
        lab.remove(&tree, &agreed).unwrap();
    }

    #[test]
    #[cfg(unix)]
    fn a_removal_that_cannot_finish_is_not_begun() {
        use std::os::unix::fs::PermissionsExt;
        let lab = Lab::new();
        let tree = lab.tree("work");
        lab.write("work/node_modules/deep/theirs/file", "x");
        let deep = tree.join("node_modules/deep/theirs");
        let mode = |mode| fs::set_permissions(&deep, fs::Permissions::from_mode(mode)).unwrap();
        mode(0o555);
        // Found out before the last look: whether the rest is as agreed comes after.
        lab.write("work/.env", "not agreed to");
        lab.refuses(&tree, &[], &[], "안에 지울 권한이 없는 폴더가 있습니다");
        fs::remove_file(tree.join(".env")).unwrap();
        // Empty, it is no obstacle to git either.
        mode(0o755);
        fs::remove_file(deep.join("file")).unwrap();
        mode(0o555);
        lab.remove(&tree, &[]).unwrap();
    }

    /// What a container leaves is somebody else's (root's), whatever its mode. As
    /// the folders in `/home` are to root: only looked at, where there are any.
    #[test]
    #[cfg(target_os = "linux")]
    fn a_folder_of_somebody_else_inside_is_not_begun_on_either() {
        use std::os::unix::fs::MetadataExt;
        let home = Path::new("/home");
        let owner = |path: &Path| path.symlink_metadata().map(|meta| meta.uid()).ok();
        let theirs = |path: &Path| owner(path) != owner(home) && fs::read_dir(path).is_ok_and(|mut d| d.next().is_some());
        let mounted = mount_in(home, &fs::read("/proc/self/mountinfo").unwrap()).is_some();
        if mounted || !fs::read_dir(home).into_iter().flatten().flatten().any(|d| theirs(&d.path())) {
            return;
        }
        let said = can_all_go(home).unwrap_err();
        assert!(said.starts_with("지우지 않았습니다. 안에 지울 권한이 없는 폴더가 있습니다: /home/"), "{said}");
    }

    #[test]
    #[cfg(target_os = "linux")]
    fn what_is_mounted_in_a_folder_keeps_it() {
        let info = r"36 1 98:0 / / rw,noatime shared:1 - ext4 /dev/root rw
41 36 98:0 /home/me/data /work/tree/data/shared rw - ext4 /dev/root rw
42 36 98:0 /home/me/\040 /work/two\040words/a\011b\134c\012d rw - ext4 /dev/root rw
43 36 0:50 / /work/trees rw - tmpfs none rw
";
        let at = |tree: &str| mount_in(Path::new(tree), info.as_bytes()).map(|at| page_text(&at));
        assert_eq!(at("/work/tree").as_deref(), Some("/work/tree/data/shared"), "a folder of the same disk");
        assert_eq!(at("/work/two words").as_deref(), Some("/work/two words/a\tb\\c\nd"));
        assert_eq!(at("/work/trees").as_deref(), Some("/work/trees"), "itself");
        for free in ["/work/tre", "/work/tree/src", "/work/two", "/work/trees/one"] {
            assert_eq!(at(free), None, "{free}");
        }
        // In the one there are several, the other is one.
        for (tree, named) in [("/sys/fs", "/sys/fs/"), ("/proc", "/proc. ")] {
            let said = can_all_go(Path::new(tree)).unwrap_err();
            assert!(said.starts_with(&format!("지우지 않았습니다. 안에 마운트된 것이 있습니다: {named}")), "{said}");
            assert!(said.ends_with(". 마운트를 해제한 뒤 다시 지우세요."), "{said}");
        }
    }

    #[test]
    fn half_a_removal_is_called_so() {
        let lab = Lab::new();
        let (tree, own) = (lab.tree("work"), lab.own("work"));
        let came_to = |code: Option<i32>, err: &str| {
            let ran = Ran { code, out: Vec::new(), cut: false, err: err.into() };
            outcome(ran, &tree, &own).unwrap_err()
        };
        assert_eq!(came_to(Some(128), "fatal: no"), "fatal: no", "not begun");
        let half = |why: &str| format!("일부만 지워졌습니다. 남은 것은 {} 에 있습니다. {why}", tree.display());
        assert_eq!(came_to(None, ""), half("git이 이유를 말하지 않고 실패했습니다"), "killed");
        fs::remove_dir_all(&own).unwrap();
        assert_eq!(came_to(Some(255), "error: no"), half("error: no"));
    }

    #[test]
    #[cfg(target_os = "linux")]
    fn two_folders_with_names_in_another_case_are_two() {
        let lab = Lab::new();
        lab.git("main", &["config", "core.ignorecase", "true"]);
        let upper = lab.at("Work");
        lab.git("main", &["worktree", "add", "-q", "-b", "one", "../Work"]);
        lab.git("main", &["-c", "core.ignorecase=false", "worktree", "add", "-q", "-b", "two", "../work"]);
        keep(&lab.at("work"), true).unwrap();
        assert_eq!((lab.why("Work").0, lab.why("work").0), (Verdict::Free, Verdict::Keep));
        keep(&lab.at("work"), false).unwrap();
        lab.remove(&lab.at("work"), &[]).unwrap();
        assert!(upper.join("a.txt").exists() && !lab.at("work").exists());
    }

    #[test]
    fn git_has_the_last_word() {
        let lab = Lab::new();
        let tree = lab.tree("work");
        lab.git("main", &["config", "status.showUntrackedFiles", "no"]);
        // One that comes after our own look at the folder.
        lab.write("work/new.txt", "new");
        let ran = take_away(&lab.at("main"), &tree).unwrap();
        assert_ne!(ran.code, Some(0));
        assert!(tree.join("new.txt").exists());
        fs::remove_file(tree.join("new.txt")).unwrap();

        // git does not remove a folder once a submodule has been checked out in it.
        // We say so first. Where none ever was, it does.
        lab.git("", &["clone", "-q", "server", "lib"]);
        lab.git("server", &["-c", "protocol.file.allow=always", "submodule", "--quiet", "add", "../lib", "vendor"]);
        lab.commit("server", "submodule");
        lab.git("main", &["pull", "-q"]);
        lab.remove(&lab.tree("none"), &[]).unwrap();
        let sub = lab.tree("sub");
        lab.git("sub", &["-c", "protocol.file.allow=always", "submodule", "--quiet", "update", "--init"]);
        let why = "지울 수 없습니다. 서브모듈이 있는 폴더는 git이 지워 주지 않습니다. \
                   서브모듈 안에도 올리지 않은 커밋이나 변경이 없으면 터미널에서 git worktree remove --force 로 지우세요.";
        for with in [&["status"][..], &["submodule", "--quiet", "deinit", "-f", "vendor"]] {
            lab.git("sub", with);
            assert_eq!(contents(&sub).unwrap_err(), why, "{with:?}");
            lab.refuses(&sub, &[], &[], why);
            assert_ne!(take_away(&lab.at("main"), &sub).unwrap().code, Some(0), "{with:?}");
        }
    }

    #[test]
    fn a_folder_marked_to_stay_is_locked_in_git() {
        let lab = Lab::new();
        let tree = lab.tree("work");
        keep(&tree, true).unwrap();
        keep(&tree, true).unwrap();
        assert_eq!(lab.why("work"), (Verdict::Keep, Why::Locked { ours: true, reason: OURS.into() }));
        assert!(lab.git("main", &["worktree", "list", "--porcelain", "-z"]).contains("\0locked 늘 남겨 둠\0"));
        assert_ne!(take_away(&lab.at("main"), &tree).unwrap().code, Some(0));
        keep(&tree, false).unwrap();
        keep(&tree, false).unwrap();
        assert_eq!(lab.why("work").0, Verdict::Free);

        lab.git("main", &["worktree", "lock", "--reason", "백업 중", "../work"]);
        assert_eq!(keep(&tree, false).unwrap_err(), "amux에서 건 잠금이 아니어서 풀지 않았습니다");
        assert!(keep(&tree, true).unwrap_err().contains("백업 중"), "git says who has it");
        assert_eq!(lab.why("work").1, Why::Locked { ours: false, reason: "백업 중".into() });
        assert!(keep(&lab.at("main"), true).is_err());
        // It is not about removing.
        lab.write("main/.git/config", "[broken");
        let said = keep(&tree, true).unwrap_err();
        assert!(said.starts_with("fatal: bad config"), "{said}");
    }

    /// What there is on this computer, as JSON for a script to compare. Only
    /// looks. `$AMUX_TREES_ROOT`: somewhere else than `~`, as it would be judged
    /// two hours from now.
    #[test]
    #[ignore]
    fn on_this_computer() {
        let root = std::env::var("AMUX_TREES_ROOT");
        let now_ms = now_ms() + if root.is_ok() { LATER } else { 0 };
        let start = std::time::Instant::now();
        let listing = list(&[root.unwrap_or("~".into())], &HashMap::new(), &[], now_ms).unwrap();
        println!("LISTED {}", serde_json::json!({ "ms": start.elapsed().as_millis() as u64, "listing": listing }));
        for tree in &listing.trees {
            let path = Path::new(&tree.path);
            let start = std::time::Instant::now();
            let found = contents(path);
            let ms = start.elapsed().as_millis() as u64;
            let (error, contents) = (found.as_ref().err(), found.as_ref().ok());
            let (changes, unpushed) = (tree.changes, tree.commits);
            println!("TREE {}", serde_json::json!({ "path": path, "ms": ms, "contents": contents, "error": error, "changes": changes, "unpushed": unpushed }));
        }
    }
}
