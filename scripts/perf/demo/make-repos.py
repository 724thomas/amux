"""Fake projects for the README demo clips, under ~/IdeaProjects/dev (a
trusted folder, so a terminal Claude starts without the trust question).

  python3 -I scripts/perf/demo/make-repos.py          # create (refuses if present)
  python3 -I scripts/perf/demo/make-repos.py --reset  # back to the first commit
  python3 -I scripts/perf/demo/make-repos.py --add    # create only the missing projects
  python3 -I scripts/perf/demo/make-repos.py --fresh  # delete (only these projects) and create

Each project is a git repository on the branch the sidebar shows, committed
as "demo" (no personal name or address). Each has .claude/settings.json so
the demo Claude answers in the default style, never starts Remote Control and
skips the person's own ~/.claude/CLAUDE.md (their rules for their own work,
which would put extra steps on screen). No permissions here: a folder whose
settings pre-approve tools gets Claude Code's trust question even under a
trusted parent folder; the demo `claude` passes --allowedTools instead.
"""
import json
import os
import re
import shutil
import subprocess
import sys

ROOT = os.path.expanduser("~/IdeaProjects/dev")
GIT = ["git", "-c", "user.name=demo", "-c", "user.email=demo@example.invalid", "-c", "init.defaultBranch=main"]
SETTINGS = {
    "outputStyle": "default",
    "remoteControlAtStartup": False,
    "claudeMdExcludes": [os.path.expanduser("~/.claude/CLAUDE.md")],
}
# The person's own skills stay listed in every session, and one of them asks
# to be read before every subagent: not in a demo. Files are changed with the
# edit tools only: a shell command that writes a file asks for permission in
# the chat (the demo would stop there), and only an edit tool's call is what
# amux types into the files window while Claude writes it.
CLAUDE_MD = """# 데모 저장소

이 저장소는 화면 녹화용 예제다.

- 서브에이전트를 띄울 때 subagent-blocks 스킬을 읽지 않는다. 이 저장소에는 그 규칙이 없다.
- 파일은 Edit, Write 도구로만 고친다. python3, sed, echo 같은 셸 명령으로 파일을 쓰지 않는다.
- 작업 폴더가 곧 저장소다. 경로는 저장소 기준 상대 경로(예: src/routes/users.js)로 쓴다. 서브에이전트에게 일을 줄 때와 셸 명령에서도 /home 으로 시작하는 절대 경로를 쓰지 않는다.
- 확인하려고 코드를 실행하지 않는다. 테스트를 쓰라는 말이 있을 때만 `node --test` 를 한 번 돌린다.
- 답과 서브에이전트의 보고는 한국어로, 짧게 쓴다.
"""

PROJECTS = {
    "pixel-forge": {
        "branch": "refactor/pipeline",
        "files": {
            "README.md": "# pixel-forge\n\n이미지 썸네일 파이프라인: 줄이고, 다듬고, 내보낸다.\n",
            "pipeline/__init__.py": "",
            "pipeline/resize.py": '''from PIL import Image


def fit(img, max_w, max_h):
    w, h = img.size
    scale = min(max_w / w, max_h / h, 1)
    return img.resize((int(w * scale), int(h * scale)))


def thumbnail(path, size):
    img = Image.open(path)
    return fit(img, size, size)


def crop_square(img):
    w, h = img.size
    side = min(w, h)
    left = (w - side) // 2
    top = (h - side) // 2
    return img.crop((left, top, left + side, top + side))
''',
            "pipeline/blur.py": '''from PIL import ImageFilter


def soften(img, radius):
    return img.filter(ImageFilter.GaussianBlur(radius))


def sharpen(img, amount):
    return img.filter(ImageFilter.UnsharpMask(radius=2, percent=amount))


def denoise(img, size):
    return img.filter(ImageFilter.MedianFilter(size))
''',
            "pipeline/export.py": '''import os


FORMATS = {"jpg": "JPEG", "png": "PNG", "webp": "WEBP"}


def save(img, path, quality):
    ext = os.path.splitext(path)[1][1:].lower()
    img.save(path, FORMATS[ext], quality=quality)
    return path


def save_all(images, folder, ext, quality):
    out = []
    for i, img in enumerate(images):
        out.append(save(img, os.path.join(folder, f"{i:04d}.{ext}"), quality))
    return out
''',
        },
    },
    "nebula-api": {
        "branch": "feat/rate-limit",
        "files": {
            "package.json": json.dumps(
                {"name": "nebula-api", "version": "0.4.0", "private": True, "scripts": {"start": "node src/server.js", "test": "node --test"}},
                indent=2,
            )
            + "\n",
            "src/server.js": '''const http = require("node:http");
const invoices = require("./routes/invoices");
const users = require("./routes/users");

const routes = [invoices, users];

const server = http.createServer((req, res) => {
  const started = Date.now();
  const route = routes.find((r) => req.url.startsWith(r.prefix));
  if (!route) {
    res.writeHead(404).end();
  } else {
    route.handle(req, res);
  }
  console.log(req.method, req.url, res.statusCode, `${Date.now() - started}ms`);
});

server.listen(8080, () => console.log("nebula-api listening on http://localhost:8080"));
''',
            "src/routes/invoices.js": '''const invoices = [
  { id: "inv_007", amount: 120, status: "paid" },
  { id: "inv_031", amount: 480, status: "open" },
];

function handle(req, res) {
  const id = req.url.split("/")[3];
  const body = id ? invoices.find((i) => i.id === id) : invoices;
  res.writeHead(body ? 200 : 404, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body ?? { error: "not found" }));
}

module.exports = { prefix: "/v1/invoices", handle };
''',
            "src/routes/users.js": '''const users = [
  { id: "u_02", name: "Mina", plan: "pro" },
  { id: "u_09", name: "Joon", plan: "free" },
];

function handle(req, res) {
  const id = req.url.split("/")[3];
  const body = id ? users.find((u) => u.id === id) : users;
  res.writeHead(body ? 200 : 404, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body ?? { error: "not found" }));
}

module.exports = { prefix: "/v1/users", handle };
''',
        },
    },
    "nebula-web": {
        "branch": "feat/pricing",
        "files": {
            "index.html": '''<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <title>Nebula</title>
  <link rel="stylesheet" href="styles.css">
</head>
<body>
  <header class="nav"><span class="logo">nebula</span><a href="#pricing">가격</a></header>
  <section class="hero">
    <h1>청구서를 자동으로</h1>
    <p>보내고, 받고, 맞춰 보는 일을 한 곳에서.</p>
  </section>
  <section class="pricing" id="pricing">
    <h2>가격</h2>
    <div class="plans">
      <article><h3>Free</h3><p class="price">0원</p><ul><li>청구서 월 10건</li></ul></article>
      <article class="featured"><h3>Pro</h3><p class="price">19,000원</p><ul><li>청구서 무제한</li><li>자동 독촉</li></ul></article>
      <article><h3>Team</h3><p class="price">49,000원</p><ul><li>멤버 10명</li><li>권한 관리</li></ul></article>
    </div>
  </section>
</body>
</html>
''',
            "styles.css": ''':root { --bg: #0b1020; --text: #e6e9f2; --muted: #8b93a7; --accent: #7aa2f7; }
body { margin: 0; font-family: system-ui, sans-serif; background: var(--bg); color: var(--text); }
.nav { display: flex; justify-content: space-between; padding: 20px 48px; }
.logo { font-weight: 700; letter-spacing: .5px; }
.hero { text-align: center; padding: 120px 24px 80px; }
.hero h1 { font-size: 56px; margin: 0; }
.pricing { padding: 0 48px 96px; }
.pricing h2 { text-align: center; font-size: 36px; }
.plans { display: grid; grid-template-columns: repeat(3, 1fr); gap: 24px; }
.plans article { background: #121a33; border-radius: 14px; padding: 24px; }
.plans article.featured { border: 1px solid var(--accent); }
.price { font-size: 40px; font-weight: 700; margin: 8px 0; }
''',
        },
    },
    "atlas-docs": {
        "branch": "docs/v2",
        "files": {
            "README.md": "# atlas-docs\n\nAtlas v2 문서.\n",
            "docs/getting-started.md": "# 시작하기\n\n설치하고 첫 프로젝트를 만든다.\n",
        },
    },
    # Twenty small modules, one per subagent (clip D). Outside home: a bare
    # folder path on screen (a command's argument) has no user name in it.
    # No Bash: twenty haiku subagents tried `git -C <folder> ...`, which asks
    # for approval in the chat (the clip stops there, the path on screen).
    # Chat mode is `claude -p`, so these permissions bring no trust question.
    # Its own CLAUDE.md: with the shared rule ("run `node --test` once when
    # asked for tests") 20 subagents tried Bash 23 times and their cards
    # showed the error. @example: a little more to write each (without the
    # failed Bash call a subagent ends sooner, and all 20 must overlap).
    # One place per Edit: a subagent's call reaches the files window whole (no
    # streaming), so a rewritten file popped into its cell in about a second
    # and twenty cells were done in 17 s. Small Edits keep every cell changing
    # for about a minute (the rule lives here, not in the one-line task, so
    # the main still sends twenty launches fast). Pilot (pilot.py, three
    # agents): about 22 Edits each over 40 s. No middle dot or em dash in the
    # answers: the person's own Stop hook blocks them, and the chat would
    # show the summary twice.
    "orbit-kit": {
        "root": "/tmp/dev",
        "settings": {"permissions": {"deny": ["Bash"]}},
        "claude_md": """# 데모 저장소

이 저장소는 화면 녹화용 예제다.

- 서브에이전트를 띄울 때 subagent-blocks 스킬을 읽지 않는다. 이 저장소에는 그 규칙이 없다.
- 이 저장소에는 셸이 없다. Bash 를 쓰지 않고, 파일은 Read, Edit, Write 도구로만 다룬다.
- 경로는 저장소 기준 상대 경로(예: src/clamp.js)로 쓴다.
- 코드와 테스트는 쓰기만 하고 실행하지 않는다. 실행 확인은 사람이 나중에 한다.
- JSDoc 에는 함수마다 @example 을 하나 넣는다.
- 답과 서브에이전트의 보고는 한국어로, 짧게 쓴다.
- 답에는 가운뎃점(·)과 긴 줄표(—)를 쓰지 않는다. 나열은 쉼표로 쓴다.

## 한 번에 한 곳씩 고친다

사람이 화면에서 코드가 고쳐지는 과정을 지켜보는 저장소다. 파일을 한 번에 다시 쓰지 말고 작게 나눠 고친다.

- src/ 의 파일은 Write 로 다시 쓰지 않는다. MultiEdit 도 쓰지 않는다.
- Edit 한 번에는 한 곳만 고친다. 여러 곳을 한 Edit 에 묶지 않는다.
- 검사 도우미 함수를 둘 때는 그것만 Edit 한 번으로 먼저 넣는다.
- 모듈 파일은 위의 함수부터 차례로, 함수마다 Edit 네 번으로 고친다.
  1. JSDoc 의 설명 줄과 @param
  2. @returns 와 @throws
  3. @example
  4. 입력 검사
- 테스트 파일은 require 와 빈 틀만 Write 로 한 번 만들고, 함수마다 Edit 세 번으로 테스트를 하나씩 더한다. 정상 입력 하나, 경계값 하나, TypeError 하나.
""",
        "branch": "feat/validation",
        "files": {
            "README.md": "# orbit-kit\n\n작은 유틸 함수 모음.\n",
            "package.json": json.dumps({"name": "orbit-kit", "version": "1.2.0", "private": True, "main": "src/index.js"}, indent=2)
            + "\n",
        },
    },
}

ORBIT_MODULES = {
    "slugify": """function slugify(text) {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}""",
    "clamp": """function clamp(n, min, max) {
  return Math.min(Math.max(n, min), max);
}""",
    "chunk": """function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}""",
    "uniq": """function uniq(list) {
  return [...new Set(list)];
}""",
    "groupBy": """function groupBy(list, key) {
  const out = {};
  for (const item of list) {
    const k = typeof key === "function" ? key(item) : item[key];
    (out[k] ??= []).push(item);
  }
  return out;
}""",
    "pick": """function pick(obj, keys) {
  const out = {};
  for (const k of keys) if (k in obj) out[k] = obj[k];
  return out;
}""",
    "omit": """function omit(obj, keys) {
  const out = { ...obj };
  for (const k of keys) delete out[k];
  return out;
}""",
    "sum": """function sum(list) {
  return list.reduce((a, b) => a + b, 0);
}""",
    "range": """function range(start, end, step = 1) {
  const out = [];
  for (let i = start; i < end; i += step) out.push(i);
  return out;
}""",
    "capitalize": """function capitalize(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}""",
    "truncate": """function truncate(text, max) {
  return text.length <= max ? text : text.slice(0, max - 1) + "…";
}""",
    "formatBytes": """const UNITS = ["B", "KB", "MB", "GB", "TB"];

function formatBytes(n) {
  let i = 0;
  while (n >= 1024 && i < UNITS.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(i ? 1 : 0)} ${UNITS[i]}`;
}""",
    "formatDuration": """function formatDuration(ms) {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  return h ? `${h}h ${m % 60}m` : m ? `${m}m ${s % 60}s` : `${s}s`;
}""",
    "parseQuery": """function parseQuery(qs) {
  const out = {};
  for (const part of qs.replace(/^\\?/, "").split("&")) {
    if (!part) continue;
    const [k, v = ""] = part.split("=");
    out[decodeURIComponent(k)] = decodeURIComponent(v);
  }
  return out;
}""",
    "debounce": """function debounce(fn, ms) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}""",
    "once": """function once(fn) {
  let done = false;
  let value;
  return (...args) => {
    if (!done) {
      done = true;
      value = fn(...args);
    }
    return value;
  };
}""",
    "retry": """async function retry(fn, times) {
  let last;
  for (let i = 0; i < times; i++) {
    try {
      return await fn(i);
    } catch (e) {
      last = e;
    }
  }
  throw last;
}""",
    "sleep": """function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}""",
    "deepMerge": """function deepMerge(a, b) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) {
    out[k] = v && typeof v === "object" && !Array.isArray(v) ? deepMerge(out[k] ?? {}, v) : v;
  }
  return out;
}""",
    "percent": """function percent(part, whole) {
  return Math.round((part / whole) * 1000) / 10;
}""",
}
# Two more functions per module: with one function a subagent was done in
# 9 to 13 s, sooner than Claude could send all twenty off (14 to 19 s), so
# never all twenty ran at once. Three functions: three JSDoc blocks, three
# checks and three functions' tests each.
ORBIT_EXTRA = {
    "slugify": r"""function isSlug(text) {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(text);
}

function uniqueSlug(text, taken) {
  const base = slugify(text);
  let slug = base;
  for (let i = 2; taken.includes(slug); i++) slug = `${base}-${i}`;
  return slug;
}""",
    "clamp": r"""function inRange(n, min, max) {
  return n >= min && n < max;
}

function wrap(n, min, max) {
  const size = max - min;
  return ((((n - min) % size) + size) % size) + min;
}""",
    "chunk": r"""function flatten(list) {
  return list.reduce((out, item) => out.concat(item), []);
}

function zip(a, b) {
  return a.slice(0, Math.min(a.length, b.length)).map((item, i) => [item, b[i]]);
}""",
    "uniq": r"""function uniqBy(list, key) {
  const seen = new Set();
  return list.filter((item) => {
    const k = typeof key === "function" ? key(item) : item[key];
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function countBy(list, key) {
  const out = {};
  for (const item of list) {
    const k = typeof key === "function" ? key(item) : item[key];
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}""",
    "groupBy": r"""function partition(list, test) {
  const yes = [];
  const no = [];
  for (const item of list) (test(item) ? yes : no).push(item);
  return [yes, no];
}

function keyBy(list, key) {
  const out = {};
  for (const item of list) out[typeof key === "function" ? key(item) : item[key]] = item;
  return out;
}""",
    "pick": r"""function pickBy(obj, test) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) if (test(v, k)) out[k] = v;
  return out;
}

function has(obj, path) {
  let cur = obj;
  for (const key of path.split(".")) {
    if (cur == null || !(key in Object(cur))) return false;
    cur = cur[key];
  }
  return true;
}""",
    "omit": r"""function omitBy(obj, test) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) if (!test(v, k)) out[k] = v;
  return out;
}

function compact(obj) {
  return omitBy(obj, (v) => v === undefined || v === null);
}""",
    "sum": r"""function mean(list) {
  return sum(list) / list.length;
}

function median(list) {
  const sorted = [...list].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}""",
    "range": r"""function times(n, fn) {
  return range(0, n).map((i) => fn(i));
}

function sample(list) {
  return list[Math.floor(Math.random() * list.length)];
}""",
    "capitalize": r"""function titleCase(text) {
  return text.split(" ").map(capitalize).join(" ");
}

function camelCase(text) {
  return text.toLowerCase().replace(/[-_ ]+(\w)/g, (_, c) => c.toUpperCase());
}""",
    "truncate": r"""function truncateMiddle(text, max) {
  if (text.length <= max) return text;
  const head = Math.ceil((max - 1) / 2);
  return text.slice(0, head) + "…" + text.slice(text.length - (max - 1 - head));
}

function wordCount(text) {
  return text.trim() ? text.trim().split(/\s+/).length : 0;
}""",
    "formatBytes": r"""function parseBytes(text) {
  const m = /^([\d.]+)\s*(B|KB|MB|GB|TB)$/i.exec(text.trim());
  if (!m) return NaN;
  return Number(m[1]) * 1024 ** UNITS.indexOf(m[2].toUpperCase());
}

function formatRate(bytes, ms) {
  return `${formatBytes((bytes * 1000) / ms)}/s`;
}""",
    "formatDuration": r"""function parseDuration(text) {
  const unit = { h: 3600000, m: 60000, s: 1000 };
  let ms = 0;
  for (const [, n, u] of text.matchAll(/(\d+)\s*(h|m|s)/g)) ms += Number(n) * unit[u];
  return ms;
}

function since(date, now = Date.now()) {
  return formatDuration(now - date.getTime());
}""",
    "parseQuery": r"""function stringifyQuery(obj) {
  return Object.entries(obj)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join("&");
}

function mergeQuery(qs, obj) {
  return stringifyQuery({ ...parseQuery(qs), ...obj });
}""",
    "debounce": r"""function throttle(fn, ms) {
  let last = 0;
  return (...args) => {
    const now = Date.now();
    if (now - last >= ms) {
      last = now;
      fn(...args);
    }
  };
}

function delay(fn, ms, ...args) {
  return setTimeout(() => fn(...args), ms);
}""",
    "once": r"""function memoize(fn) {
  const cache = new Map();
  return (arg) => {
    if (!cache.has(arg)) cache.set(arg, fn(arg));
    return cache.get(arg);
  };
}

function after(n, fn) {
  let count = 0;
  return (...args) => (++count >= n ? fn(...args) : undefined);
}""",
    "retry": r"""function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), ms)),
  ]);
}

function backoff(attempt, base = 100) {
  return base * 2 ** attempt;
}""",
    "sleep": r"""async function waitFor(test, ms, step = 50) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await test()) return true;
    await sleep(step);
  }
  return false;
}

function timeout(ms) {
  return new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), ms));
}""",
    "deepMerge": r"""function deepClone(value) {
  if (Array.isArray(value)) return value.map(deepClone);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, deepClone(v)]));
  }
  return value;
}

function isPlainObject(value) {
  return Object.prototype.toString.call(value) === "[object Object]";
}""",
    "percent": r"""function ratio(a, b) {
  return b === 0 ? 0 : a / b;
}

function round(n, digits = 0) {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}""",
}
for _name, _body in ORBIT_MODULES.items():
    _all = f"{_body}\n\n{ORBIT_EXTRA[_name]}"
    _exports = ", ".join(re.findall(r"^(?:async )?function (\w+)", _all, re.M))
    PROJECTS["orbit-kit"]["files"][f"src/{_name}.js"] = f"{_all}\n\nmodule.exports = {{ {_exports} }};\n"
PROJECTS["orbit-kit"]["files"]["src/index.js"] = (
    "module.exports = {\n" + "".join(f'  ...require("./{n}"),\n' for n in ORBIT_MODULES) + "};\n"
)


def git(cwd, *args):
    subprocess.run(GIT + list(args), cwd=cwd, check=True, stdout=subprocess.DEVNULL)


def project_dir(name):
    return os.path.join(PROJECTS[name].get("root", ROOT), name)


def create_project(name, p):
    d = project_dir(name)
    if os.path.exists(d):
        sys.exit(f"{d} already exists")
    files = dict(p["files"])
    files[".claude/settings.json"] = json.dumps({**SETTINGS, **p.get("settings", {})}, indent=2) + "\n"
    files["CLAUDE.md"] = p.get("claude_md", CLAUDE_MD)
    for rel, body in files.items():
        path = os.path.join(d, rel)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w") as f:
            f.write(body)
    git(d, "init", "-q")
    git(d, "add", "-A")
    git(d, "commit", "-q", "-m", "init")
    git(d, "checkout", "-q", "-b", p["branch"])


def create():
    if os.path.exists(ROOT):
        sys.exit(f"{ROOT} already exists; use --reset or --add")
    for name, p in PROJECTS.items():
        create_project(name, p)
    print("created", ROOT)


def add():
    """Create only the projects that are not there yet; the rest are left alone."""
    for name, p in PROJECTS.items():
        if not os.path.exists(project_dir(name)):
            create_project(name, p)
            print("added", project_dir(name))


def reset():
    for name in PROJECTS:
        d = project_dir(name)
        git(d, "reset", "-q", "--hard", "main")
        git(d, "clean", "-q", "-fdx")
    print("reset", ROOT)


def fresh():
    """Delete ROOT, but only when it holds nothing but these projects."""
    if os.path.exists(ROOT):
        extra = set(os.listdir(ROOT)) - set(PROJECTS)
        if extra:
            sys.exit(f"{ROOT} holds more than the demo projects: {sorted(extra)}")
        shutil.rmtree(ROOT)
    create()


if __name__ == "__main__":
    if "--reset" in sys.argv:
        reset()
    elif "--add" in sys.argv:
        add()
    elif "--fresh" in sys.argv:
        fresh()
    else:
        create()
