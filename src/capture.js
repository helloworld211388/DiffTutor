const { tr } = require("./i18n");
const path = require("node:path");
const fs = require("node:fs/promises");
const os = require("node:os");
const { createHash } = require("node:crypto");
const { isUtf8 } = require("node:buffer");
const { promisify } = require("node:util");
const exec = promisify(require("node:child_process").execFile);
const { createAddedFileDiff, parseUnifiedDiff, compactDiff } = require("./diff");

const { header, numbered, formatSource, codeSize, patchRows, rangesOf } = require("./evidence");
const { readingPlan, tokens } = require("./budget");
const { comparisonLabel } = require("./versions");

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_CHANGED = 40;
const SCRIPT = /\.[cm]?[jt]sx?$/i;
const GENERATED = /^(?:\.git|\.svn|\.hg|\.venv|\.next|\.cache|\.build|dist|out|node_modules|build|coverage|vendor|__pycache__|target|generated|package-lock\.json|yarn\.lock|pnpm-lock\.yaml|.*\.lock)$/i;
const PRIVATE = /^(?:\.?env(?:[.-].*)?|\.ssh|\.aws|\.gnupg|\.npmrc|\.netrc|\.pypirc|id_(?:rsa|dsa|ecdsa|ed25519).*|\.?credentials?(?:\..*)?|\.?secrets?(?:\..*)?|\.?api[-_]?keys?(?:\..*)?|auth\.json|.*\.(?:key|pem|pfx|p12|crt|keystore|jks|kdbx))$/i;
const ASSET = /(?:\.(?:min|generated)\.[^/]+|\.(?:map|png|jpe?g|gif|webp|svgz|psd|pdf|vsix|zip|tar|gz|jar|exe|dll|so|bin|db|sqlite3?|woff2?|ttf|mp[34]|mov|dmg|wasm))$/i;

function isAllowedPath(name) {
  return typeof name === "string" && !/[:\\\x00-\x1f\x7f\ufffd]/.test(name)
    && name.split("/").every(part => part && part !== "." && part !== ".."
      && !GENERATED.test(part) && !PRIVATE.test(part))
    && !ASSET.test(name);
}

// Do not transmit the rest of the file or the deleted side of its diff if a
// credential is recognized. This is a conservative filter, not a secret scanner.
function safeText(text) {
  // A SecretStorage lookup identifier is a name, not the stored value.
  // Limit this exception to dotted names actually used as lookup keys.
  const assignments = text.replace(
    /^[ \t]*(?:export +)?const +([A-Z][A-Z0-9_]*SECRET)\s*=\s*["'][A-Za-z]+(?:\.[a-zA-Z]+){1,3}["'];?[ \t]*$/gm,
    (declaration, key) => text.includes(".secrets.get(" + key + ")") ? "" : declaration,
  );
  return !text.includes("\0")
    && !/-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:sk-(?:proj-)?|gh[pousr]_|github_pat_|xox[baprs]-|AKIA)[\w-]{16,}/.test(text)
    && !/(?:\b|_)(?:api[_-]?key|password|secret|access[_-]?token|auth[_-]?token)\b["']?\s*[:=]\s*["'][^\s"'$]{8,}["']/i.test(assignments)
    && !/^\s*(?:export +)?(?:[\w.-]+[_-])?(?:api[_-]?key|password|secret|access[_-]?token|auth[_-]?token)\s*[:=]\s*[\w/+.-]{8,}\s*$/im.test(text);
}

async function git(root, args, limit = 32 * 1024 * 1024) {
  const { stdout } = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args], {
    cwd: root, encoding: "buffer", maxBuffer: limit, timeout: 20000,
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" },
  });
  return stdout;
}

function nul(buf) {
  return buf.toString("utf8").split("\0").filter(Boolean);
}

// Keep only regular blobs. In particular, never resolve a historical link
// against today's filesystem, even when its target is inside the repository.
async function tree(root, hash) {
  const blobs = new Map();
  if (!hash) return blobs;
  const staged = hash === "INDEX";
  const args = staged ? ["ls-files", "--stage", "-z"] : ["ls-tree", "-rz", "--full-tree", hash];
  // Only index stage 0 represents an unambiguous, resolved file.
  const pattern = staged ? /^100(?:644|755) ([a-f0-9]+) 0\t(.+)$/ : /^100(?:644|755) blob ([a-f0-9]+)\t(.+)$/;
  for (const item of nul(await git(root, args))) {
    const entry = pattern.exec(item);
    if (entry && isAllowedPath(entry[2])) blobs.set(entry[2], entry[1]);
  }
  return blobs;
}

// Git decides whether a move is a rename and how much changed. Building a
// union of file names instead would turn every move into a deletion + addition.
async function nameStatus(root, revision, base) {
  const options = ["--name-status", "-z", "--find-renames", "--no-ext-diff", "--no-textconv", "--ignore-submodules=all"];
  let args;
  if (revision === "INDEX" || (revision === "WORKTREE" && !base)) {
    args = ["diff", "--cached", ...options, ...(base ? [base] : [])];
  } else if (revision === "UNSTAGED" || revision === "WORKTREE") {
    args = ["diff", ...options, ...(revision === "WORKTREE" ? [base] : [])];
  } else {
    args = base ? ["diff", ...options, base, revision]
      : ["diff-tree", "--root", "-r", "--no-commit-id", ...options, revision];
  }
  const fields = nul(await git(root, [...args, "--"]));
  const entries = new Map();
  for (let i = 0; i < fields.length;) {
    const code = fields[i++];
    const oldPath = code[0] === "R" ? fields[i++] : undefined;
    const name = fields[i++];
    if (entries.get(name)?.status === "U") continue;
    const detail = { path: name, status: code[0] };
    if (oldPath) Object.assign(detail, { oldPath, unchanged: code === "R100" });
    entries.set(name, detail);
  }
  return entries;
}

async function index(root, ref, buffers) {
  const live = ref === "WORKTREE" || ref === "UNSTAGED";
  if (!live && ref !== "INDEX" && !/^[0-9a-f]{4,64}$/i.test(ref)) throw Error(tr("validCommit"));
  if (String(await git(root, ["rev-parse", "--show-prefix"])).trim()) throw Error(tr("repoRoot"));
  let revision = ref;
  let base;
  let merge = false;
  if (ref === "UNSTAGED") {
    base = "INDEX";
  } else if (live || ref === "INDEX") {
    try {
      base = String(await git(root, ["rev-parse", "--verify", "--quiet", "HEAD"])).trim();
    } catch (err) {
      if (err.code !== 1) throw err; // Unborn branch
    }
  } else {
    const commits = String(await git(root, ["rev-list", "--parents", "-1", ref])).trim().split(" ");
    [revision, base] = commits;
    merge = commits.length > 2;
    if (!revision) throw Error(tr("commitMissing"));
  }
  const [before, entries, next] = await Promise.all([
    tree(root, base), nameStatus(root, revision, base),
    ref === "UNSTAGED" ? null : tree(root, live ? "INDEX" : revision),
  ]);
  const after = live ? new Set((next ?? before).keys()) : next;
  if (live) {
    for (const { path: name, status } of entries.values()) {
      if (status === "D") after.delete(name);
    }
    const untracked = nul(await git(root, ["ls-files", "--others", "--exclude-standard", "-z"]));
    for (const name of untracked) {
      if (isAllowedPath(name)) after.add(name);
      // A file can reappear at its old path after its deletion was staged.
      entries.set(name, { path: name, status: before.has(name) ? "M" : "A" });
    }
    for (const name of Object.keys(buffers)) {
      if (!after.has(name)) continue;
      const detail = entries.get(name);
      if (!detail) entries.set(name, { path: name, status: before.has(name) ? "M" : "A" });
      else if (detail.status === "R") detail.unchanged = false;
    }
  }
  const changed = new Map();
  for (const [name, detail] of entries) {
    const { status, oldPath } = detail;
    if (!["A", "D", "M", "R"].includes(status) || !isAllowedPath(name) || !safeText(name)) continue;
    if (status !== "D" && !after.has(name)) continue;
    if (status !== "A" && (!before.has(oldPath || name) || (oldPath && !safeText(oldPath)))) continue;
    changed.set(name, detail);
  }
  // Do not let a filtered change re-enter through unchanged dependencies
  // (for example, a credential file renamed to a seemingly safe module).
  const blocked = new Set([...entries.keys()].filter(name => !changed.has(name)));
  return { root, before, after, live, revision, base, merge, changed, blocked, buffers: live ? buffers : {} };
}

async function listChanges(root, ref = "WORKTREE", buffers = {}) {
  return [...(await index(await fs.realpath(root), ref, buffers)).changed.keys()].sort();
}

async function listChangeDetails(root, ref = "WORKTREE", buffers = {}) {
  const repo = await index(await fs.realpath(root), ref, buffers);
  return [...repo.changed.values()].sort((a, b) => a.path.localeCompare(b.path));
}

class Skip extends Error {}

async function read(repo, name, side) {
  const entries = repo[side];
  if (!entries.has(name)) return null;
  let raw;
  try {
    if (side === "after" && repo.live) {
      const file = path.join(repo.root, name);
      if (await fs.realpath(file) !== file) throw new Skip();
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.size > MAX_BYTES) throw new Skip();
      if (Object.hasOwn(repo.buffers, name)) raw = Buffer.from(repo.buffers[name], "utf8");
      else {
        const handle = await fs.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
        try { raw = await handle.readFile(); }
        finally { await handle.close(); }
      }
    } else {
      raw = await git(repo.root, ["cat-file", "blob", entries.get(name)], MAX_BYTES);
    }
  } catch (err) {
    if (err.code === "ENOENT" && side === "after" && repo.live) return null;
    if (["ELOOP", "EISDIR", "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"].includes(err.code)) throw new Skip();
    throw err;
  }
  if (raw.length > MAX_BYTES || !isUtf8(raw)) throw new Skip();
  const text = raw.toString("utf8");
  if (!safeText(text)) throw new Skip();
  return text;
}

// Use the exact same text for diff generation, model evidence and hashing,
// including unsaved buffers. Run outside the checkout to avoid its diff drivers.
async function compare(before, after) {
  if (before === after) return "";
  if (!before) return createAddedFileDiff(after);
  if (!after) return createAddedFileDiff(before)
    .replace(/^@@ -0,0 \+1,(\d+) @@/, "@@ -1,$1 +0,0 @@").replace(/^\+/gm, "-");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "diff-lesson-"));
  try {
    await fs.writeFile(path.join(dir, "before"), before);
    await fs.writeFile(path.join(dir, "after"), after);
    try {
      await git(dir, ["diff", "--no-index", "--no-ext-diff", "--no-textconv", "--no-color", "--", "before", "after"]);
      return "";
    } catch (err) {
      if (err.code !== 1) throw err;
      const diff = err.stdout.toString("utf8");
      const start = diff.search(/^@@ /m);
      return start < 0 ? "" : diff.slice(start).replace(/\n$/, "");
    }
  } finally {
    await fs.rm(dir, { force: true, recursive: true });
  }
}

const stem = name => name.replace(SCRIPT, "").replace(/\/index$/, "");

function modules(file) {
  const targets = new Set();
  const pattern = /(?:\bfrom|\bimport|\brequire\s*\(|\bimport\s*\()\s*["'](\.{1,2}\/[^"'\n]+)["']/g;
  for (const match of file.text.matchAll(pattern)) {
    targets.add(stem(path.posix.join(path.posix.dirname(file.path), match[1])));
  }
  return targets;
}

// A navigation aid for the selected snapshot. Only show links between
// files that actually made it into the lesson, never other project paths.
function importLinks(files) {
  const paths = new Map(files.filter(f => SCRIPT.test(f.path) && f.side === "after")
    .map(f => [stem(f.path), f]));
  const links = [];
  for (const file of paths.values()) {
    for (const target of modules(file)) {
      const dependency = paths.get(target);
      if (dependency && file !== dependency) links.push([file.path, dependency.path]);
      if (links.length === 32) return links;
    }
  }
  return links;
}

async function possibleCallers(repo, own) {
  const patterns = [...own].flatMap(key => ["-e", "/" + path.posix.basename(key)]);
  const callers = new Set(Object.keys(repo.buffers));
  try {
    const version = repo.live ? "--untracked" : repo.revision === "INDEX" ? "--cached" : repo.revision;
    const hits = await git(repo.root, ["grep", "-IlzF", "--no-textconv", ...patterns,
      version, "--", "*.js", "*.jsx", "*.ts", "*.tsx", "*.mjs", "*.cjs", "*.mts", "*.cts"]);
    for (const hit of nul(hits)) callers.add(version.startsWith("--") ? hit : hit.slice(repo.revision.length + 1));
  } catch (err) {
    if (err.code !== 1) throw err; // No matches is normal
  }
  return callers;
}

// Only unchanged neighbors may be attached automatically. Changed files are
// separate suggestions requiring explicit approval in the file picker.
async function related(repo, changed, selected) {
  const files = changed.filter(file => SCRIPT.test(file.path) && file.side === "after");
  if (!files.length) return [];
  const own = new Set(files.map(file => stem(file.path)));
  const imports = new Set(files.flatMap(file => [...modules(file)]));
  const callers = selected ? repo.changed : await possibleCallers(repo, own);
  const candidates = [];
  for (const name of selected ? repo.changed.keys() : repo.after.keys()) {
    if (!SCRIPT.test(name) || !repo.after.has(name) || repo.blocked.has(name) || !safeText(name)
      || own.has(stem(name)) || (selected ? selected.has(name) : repo.changed.has(name))) continue;
    if (callers.has(name) || imports.has(stem(name))) candidates.push(name);
  }
  const priority = name => +imports.has(stem(name)) + 2 * /(?:^|[./])(tests?|spec)(?:[./]|$)/i.test(name);
  candidates.sort((a, b) => priority(b) - priority(a));
  const result = [];
  for (const name of candidates.slice(0, 32)) {
    try {
      const text = await read(repo, name, "after");
      if (!text) continue;
      const file = { path: name, text, side: "after", focus: [] };
      if (imports.has(stem(name)) || [...modules(file)].some(key => own.has(key))) {
        if (selected) await read(repo, repo.changed.get(name).oldPath || name, "before");
        result.push(file);
      }
      if (result.length === 8) break;
    } catch (err) {
      if (!(err instanceof Skip)) throw err;
    }
  }
  return result;
}

async function listRelatedChanges(root, ref = "WORKTREE", paths = [], buffers = {}) {
  const repo = await index(await fs.realpath(root), ref, buffers);
  const { selected } = selectChanges(repo, paths);
  const files = [];
  for (const { path: name, oldPath } of selected.slice(0, MAX_CHANGED)) {
    if (!SCRIPT.test(name)) continue;
    try {
      const text = await read(repo, name, "after");
      if (!text) continue;
      await read(repo, oldPath || name, "before");
      files.push({ path: name, text, side: "after" });
    } catch (err) {
      if (!(err instanceof Skip)) throw err;
    }
  }
  const suggestions = await related(repo, files, new Set(selected.map(item => item.path)));
  return suggestions.map(file => file.path);
}

// Track named imports only between the actual supplied modules. Prioritize
// one site per symbol before repeated calls to the same helper. Otherwise a
// long test suite can consume all the space before reaching a new assertion.
function linkedSymbols(files) {
  const modules = new Map();
  const links = new Map();
  for (const file of files) {
    if (file.side === "after" && SCRIPT.test(file.path)) {
      modules.set(stem(file.path), file);
      links.set(file, new Map());
    }
  }
  for (const caller of modules.values()) {
    const imports = /\b(?:import|const)\s*\{([^}]{1,600})\}\s*(?:from|=\s*require\s*\()\s*['"](\.{1,2}\/[^"'\n]+)['"]/g;
    for (const [, names, specifier] of caller.text.matchAll(imports)) {
      const file = modules.get(stem(path.posix.join(path.posix.dirname(caller.path), specifier)));
      if (!file) continue;
      for (const item of names.split(",")) {
        const [name, alias] = item.trim().split(/\s+as\s+|\s*:\s*/);
        const symbols = links.get(file);
        if (!symbols.has(name)) symbols.set(name, new Set());
        const users = symbols.get(name);
        users.add(caller);
        links.get(caller).set(alias || name, users);
      }
    }
  }
  return links;
}

function evidence(file, budget, references, patch = new Map()) {
  const lines = file.text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
  const hash = createHash("sha256").update(file.text).digest("hex");
  const rows = new Map(patch);
  let remaining = budget - header(file).length;
  const focus = [...(file.focus || [])];
  if (references?.size) {
    const found = new Map();
    const regions = file.regions ?? [];
    let region = 0;
    for (let i = 0; i < lines.length; i++) {
      while (region < regions.length && i >= regions[region][1]) region++;
      const edited = region < regions.length && i >= regions[region][0];
      for (const [, name] of lines[i].matchAll(/\b([a-zA-Z_$][\w$]*)\s*\(/g)) {
        if (!references.has(name) || (found.has(name) && (!edited || found.get(name).edited))) continue;
        found.set(name, { index: i, edited, callers: references.get(name).size });
      }
      if (region === regions.length && found.size === references.size) break;
    }
    const links = [...found.values()].sort((a, b) => b.edited - a.edited || b.callers - a.callers);
    focus.splice(1, 0, ...links.slice(0, 20).map(link => link.index));
  }
  if (!focus.length) focus.push(0);
  function add(i) {
    if (i < 0 || i >= lines.length || rows.has(i) || remaining < 4) return;
    const cost = numbered(lines[i], i).length + 1;
    if (cost <= remaining) {
      rows.set(i, lines[i]);
      remaining -= cost;
    }
  }
  const first = focus[0];
  if (!rows.has(first) && lines[first] && lines[first].length > remaining && remaining > 12) {
    const end = remaining - numbered("", first).length - 1;
    rows.set(first, lines[first].slice(0, end - 1).replace(/[\uD800-\uDBFF]$/, "") + "…");
    remaining = 0;
  }
  for (let offset = 0; offset < 60 && remaining > 3; offset++) {
    for (const i of focus.slice(0, 50)) {
      add(i + offset);
      if (offset > 2) add(i - offset + 2);
    }
  }
  // Prefer complete small files, but don't fill spare room with unrelated
  // prefixes of large files.
  if (remaining > 0 && rows.size < lines.length) {
    let need = 0;
    for (let i = 0; i < lines.length && need <= remaining; i++) {
      if (!rows.has(i)) need += numbered(lines[i], i).length + 1;
    }
    if (need <= remaining) for (let i = 0; i < lines.length; i++) add(i);
  }
  if (!rows.size) return;
  return { path: file.path, side: file.side, hash, ranges: rangesOf(rows, patch),
    complete: rows.size === lines.length && [...rows].every(([i, text]) => lines[i] === text) };
}

function fit(changes, neighbors, total, coverage) {
  // Number whole hunks first. Preserve a small share for definitions, tests
  // and a fallback source excerpt when a single row exceeds the entire patch.
  const reserve = Math.min(Math.floor(total / 4), 220 * changes.length + 600 * neighbors.length);
  let remaining = total - reserve;
  const sorted = [...changes].sort((a, b) => a.patch.length - b.patch.length);
  let count = sorted.length;
  const patches = new Map();
  for (const change of sorted) {
    const allowance = Math.floor((remaining + 2) / count--) - 2;
    change.part = compactDiff(change.patch, change.hunks, allowance);
    if (change.part) {
      remaining -= change.part.length + 2;
      if (change.source) patches.set(change.source, patchRows(change.part));
    }
  }
  remaining = total - changes.filter(c => c.part).map(c => c.part).join("\n\n").length;
  const targets = changes.filter(c => c.part && c.source).map(c => c.source);
  const references = linkedSymbols([...targets, ...neighbors]);
  const included = new Map();
  let extraCount = 0;
  function allocate(sources, available) {
    let count = sources.length;
    for (const source of [...sources].sort((a, b) => a.text.length - b.text.length)) {
      const allocation = Math.floor(available / count--) - (extraCount ? 2 : 0);
      const file = evidence(source, allocation, references.get(source), patches.get(source)?.[source.side]);
      if (file) {
        included.set(source, file);
        const len = formatSource([file], true).length;
        if (len) {
          const cost = len + (extraCount++ ? 2 : 0);
          available -= cost;
          remaining -= cost;
        }
      }
      if (!file?.complete) coverage.sourcePartial.push(source.path);
    }
  }
  const auxiliary = Math.min(Math.floor(remaining / 3), neighbors.length * 2200);
  allocate(targets, remaining - auxiliary);
  allocate(neighbors, remaining);
  const stats = { files: 0, additions: 0, deletions: 0 };
  const diffs = [], previous = [];
  for (const { path: name, oldPath, source, hunks, part } of changes) {
    const old = patches.get(source)?.before;
    if (!part || (source && !included.has(source) && !old?.size)) {
      coverage.omitted.push(name);
      continue;
    }
    if (oldPath) coverage.renames.push({ oldPath, path: name, unchanged: !hunks.length });
    if (part.endsWith("\n[Diff truncated]")) coverage.diffPartial.push(name);
    if (coverage.diffPartial.includes(name) || coverage.sourcePartial.includes(name)) coverage.partial.push(name);
    else coverage.full.push(name);
    if (source?.side === "after" && old.size) {
      previous.push({ path: oldPath || name, side: "before", ranges: rangesOf(old, old) });
    }
    diffs.push(part);
    stats.files++;
    for (const item of hunks) {
      stats.additions += item.diff.match(/^\+/gm)?.length ?? 0;
      stats.deletions += item.diff.match(/^-/gm)?.length ?? 0;
    }
  }
  const files = [...targets, ...neighbors].map(file => included.get(file)).filter(Boolean);
  coverage.imports = importLinks([...included.keys()]);
  coverage.related = neighbors.map(file => file.path).filter(name => files.some(f => f.path === name));
  return { format: 3, diff: diffs.join("\n\n"), previous, stats, files };
}

function priority({ path: name, status }) {
  // On large changes preserve source, tests and additions before spending the
  // per-request file cap on documentation or whole deleted directories.
  const code = /\.(?:[cm]?[jt]sx?|swift|py|go|java|kt|rs|rb|php|vue|c|h|cpp|cs|sh|css|html)$/i.test(name);
  return (code ? 4 : 0) + (status === "D" ? 0 : 2) + (status === "A" ? 1 : 0);
}

function selectChanges(repo, paths, hunk) {
  if (hunk) {
    const name = hunk.filePath;
    if (!isAllowedPath(name) || !safeText(name) || repo?.blocked.has(name)
      || (repo && !repo.after.has(name) && !repo.before.has(name))) {
      throw Error(tr("fileMissing"));
    }
    return { selected: [{ path: name }], skipped: 0 };
  }
  if (!paths) return {
    selected: [...repo.changed.values()].sort((a, b) => priority(b) - priority(a)),
    skipped: repo.blocked.size,
  };
  const oldNames = new Map();
  for (const detail of repo.changed.values()) {
    if (detail.oldPath) oldNames.set(detail.oldPath, detail);
  }
  const requested = [...new Set(paths)].map(name => repo.changed.get(name) || oldNames.get(name));
  return {
    selected: [...new Set(requested.filter(Boolean))],
    skipped: requested.filter(detail => !detail).length,
  };
}

async function prepareChange(repo, detail, hunk) {
  const { path: name, oldPath } = detail;
  let before, after, body;
  if (hunk) {
    before = hunk.originalText;
    after = hunk.text;
    body = hunk.diff;
    if (repo) {
      const actual = await read(repo, name, "after");
      if (after && (actual === null || (!repo.live && actual !== after))) throw new Skip();
      if (before == null) before = await read(repo, name, "before");
    }
    if (Buffer.byteLength(before ?? "") > MAX_BYTES || Buffer.byteLength(after) > MAX_BYTES ||
      ![before ?? "", after, body].every(safeText)) throw new Skip();
  } else {
    before = await read(repo, oldPath || name, "before");
    after = await read(repo, name, "after");
    if (oldPath && before !== null && before === after) {
      return { path: name, oldPath, hunks: [], patch: "rename from " + oldPath + "\nrename to " + name };
    }
    body = await compare(before, after);
  }
  if (!body) throw new Skip();
  const hunks = parseUnifiedDiff(body);
  const text = after || before;
  if (!hunks.length || !text) throw new Skip();
  const last = text.split("\n").length - 1;
  const focus = hunks.map(item => Math.max(0, Math.min(last,
    (after ? item.firstChangedNewLine : item.oldStart) - 1)));
  const regions = SCRIPT.test(name) && after ? hunks.map(item =>
    [item.firstChangedNewLine - 1, item.newStart - 1 + item.newCount]) : undefined;
  return {
    path: name, oldPath, hunks,
    patch: "--- a/" + (oldPath || name) + "\n+++ b/" + name + "\n" + body,
    source: { path: name, side: after ? "after" : "before", text, focus, regions },
  };
}

function renameLesson(renames) {
  const paths = renames.map(item => item.oldPath + " → " + item.path).join("、");
  return {
    title: tr("renameTitle"),
    summary: tr("renameSummary", paths),
    concept: tr("pathConcept"),
    why: tr("pathWhy"),
    tour: [],
    takeaways: [tr("pathCheck"), tr("testPath")],
  };
}

async function capture({
  root, ref = "WORKTREE", buffers = {}, paths, hunk,
  plan, signal,
}) {
  plan ??= await readingPlan();
  const virtual = hunk?.historical && ref === "WORKTREE";
  const repo = virtual ? undefined : await index(await fs.realpath(root), ref, buffers);
  const { selected, skipped } = selectChanges(repo, paths, hunk);
  const limit = plan.files;
  const initial = {
    total: selected.length + skipped, skipped,
  };
  const changes = [];
  let bytes = 0;
  let examined = 0;
  for (const detail of selected.slice(0, limit)) {
    signal?.throwIfAborted();
    if (bytes >= 24 * 1024 * 1024) break;
    examined++;
    try {
      const change = await prepareChange(repo, detail, hunk);
      bytes += change.patch.length + (change.source?.text.length || 0);
      changes.push(change);
    } catch (err) {
      if (!(err instanceof Skip)) throw err;
      initial.skipped++;
    }
  }
  if (!changes.length) {
    if (ref === "WORKTREE" && !paths && !hunk) {
      throw Error(tr("emptyWork"));
    }
    throw Error(tr("emptyDiff"));
  }
  const sources = changes.map(item => item.source).filter(Boolean);
  const neighbors = repo && plan.mode !== "quick" ? await related(repo, sources) : [];
  if (neighbors.length) {
    // Tests often import an unchanged caller rather than the changed helper.
    const second = await related(repo, neighbors);
    const direct = new Set(neighbors.map(n => n.path));
    neighbors.push(...second.filter(n => !direct.has(n.path) && /(?:^|[./])(tests?|spec)(?:[./]|$)/i.test(n.path)).slice(0, 4));
  }
  let total = plan.characters;
  let result, coverage;
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    coverage = { ...initial, full: [], partial: [], diffPartial: [], sourcePartial: [], renames: [],
      omitted: selected.slice(examined).map(item => item.path) };
    result = fit(changes, neighbors, total, coverage);
    result.characters = codeSize(result);
    const used = tokens(formatSource(result.files, true) + "\nDiff\n" + result.diff);
    if (used <= plan.codeTokens) {
      result.reading = { ...plan, used };
      break;
    }
    if (attempt >= 5) throw Error(tr("tooLarge"));
    total = Math.floor(result.characters * plan.codeTokens / used * 0.94);
  }
  const onlyRenames = result.stats.files > 0 && coverage.renames.filter(r => r.unchanged).length === result.stats.files;
  if (!result.diff || (!onlyRenames && !result.previous.length && !result.files.some(file => sources.some(src => src.path === file.path)
    && file.ranges.some(range => range.text.trim())))) {
    throw Error(tr("emptyBudget"));
  }
  const revision = virtual ? "VIRTUAL" : repo.revision;
  const labels = { WORKTREE: tr("workspace"), INDEX: tr("index"), UNSTAGED: tr("unstagedWork") };
  const label = hunk ? hunk.filePath : labels[revision] || comparisonLabel(revision, repo.base, repo.merge);
  return {
    revision, label, ...result, coverage,
    truncated: !!(coverage.omitted.length || coverage.diffPartial.length || coverage.sourcePartial.length),
    ...(onlyRenames ? { localLesson: renameLesson(coverage.renames) } : {}),
  };
}

// Re-read only the exact sources already authorized and hashed for this
// lesson. A changed working copy or index may never replace a saved version.
async function reopen(root, snapshot, buffers, signal) {
  if (snapshot.format !== 3 || snapshot.revision === "VIRTUAL") return [];
  const requested = snapshot.files.filter(f => !f.complete && f.side === "after" &&
    isAllowedPath(f.path) && safeText(f.path) && f.hash);
  if (!requested.length) return [];
  const repo = await index(await fs.realpath(root), snapshot.revision, buffers);
  const result = [];
  for (const file of requested) {
    signal?.throwIfAborted();
    if (repo.blocked.has(file.path)) continue;
    try {
      const text = await read(repo, file.path, "after");
      if (text && createHash("sha256").update(text).digest("hex") === file.hash) {
        result.push({ file, lines: text.split(/\r?\n/) });
      }
    } catch (err) {
      if (!(err instanceof Skip)) throw err;
    }
  }
  return result;
}

module.exports = { reopen, capture, formatSource, isAllowedPath, listChanges, listChangeDetails, listRelatedChanges, safeText };
