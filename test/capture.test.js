const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const crypto = require("node:crypto");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { readingPlan } = require("../src/budget");
const { capture, listChanges, listChangeDetails, listRelatedChanges, formatSource, isAllowedPath } = require("../src/capture");

async function repo(t, files) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "capture-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", [
    "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
    "-c", "commit.gpgSign=false", "-c", "core.hooksPath=/dev/null", ...args,
  ], { encoding: "utf8", cwd: root }).trim();
  async function write(relative, content) {
    const file = path.join(root, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    if (content === null) await fs.unlink(file);
    else await fs.writeFile(file, content);
  }
  function commit() {
    git("add", "-A");
    git("commit", "-qm", "sample");
    return git("rev-parse", "HEAD");
  }
  git("init", "-q");
  for (const [file, content] of Object.entries(files)) await write(file, content);
  return { root, git, write, commit };
}

test("combines HEAD, index, unsaved buffers and untracked files without writing to the project", async (t) => {
  const { root, git, write, commit } = await repo(t, { "a.ts": "ONE\n", "b.ts": "OLD\n", "x.ts": "FOUR\n" });
  commit();
  await write("a.ts", "TWO\n");
  git("add", "a.ts");
  await write("a.ts", "THREE\n");
  await write("b.ts", null);
  await write("新增 文件.ts", "DISK\n");
  const buffers = { "a.ts": "UNSAVED\n", "新增 文件.ts": "ADDED\n", "x.ts": "X\n" };
  const status = git("status", "--porcelain");
  assert.deepEqual(await listChanges(root, "WORKTREE", buffers), ["a.ts", "b.ts", "x.ts", "新增 文件.ts"]);
  const snap = await capture({ root, buffers });
  assert.equal(snap.revision, "WORKTREE");
  assert.deepEqual(snap.stats, { files: 4, additions: 3, deletions: 3 });
  assert.match(snap.diff, /-1: ONE\n\+1: UNSAVED/);
  assert.doesNotMatch(snap.diff, /TWO|THREE|DISK/);
  const deleted = snap.files.find((f) => f.path === "b.ts");
  assert.equal(deleted.side, "before");
  assert.equal(deleted.hash, crypto.createHash("sha256").update("OLD\n").digest("hex"));
  assert.match(formatSource(snap.files), /1: ADDED/);
  assert.equal(git("status", "--porcelain"), status);
  assert.equal(await fs.readFile(path.join(root, "a.ts"), "utf8"), "THREE\n");
});

test("supports a fresh repo, the first commit, and an unchanged tree", async (t) => {
  const { root, commit } = await repo(t, { "first.py": "print(1)\n" });
  const first = await capture({ root });
  const hash = commit();
  assert.deepEqual(await listChanges(root), []);
  await assert.rejects(capture({ root }), /未提交.*历史提交/);
  assert.deepEqual(await listChanges(root, hash), ["first.py"]);
  assert.equal((await capture({ root, ref: hash })).diff, first.diff);
  await assert.rejects(capture({ root, ref: "--help" }));
});

test("uses the requested historical snapshot including unchanged imports, callers and tests", async (t) => {
  const { root, write, commit } = await repo(t, {
    "lib/a.ts": "import { x } from './b';\nexport function price() { return x; }\n",
    "lib/b.ts": "export const x = 100;\n",
    "page.tsx": "import { price } from './lib/a.js';\nprice();\n",
    "test/test.ts": "const {price} = require('../lib/a');\nvalidate(price());\n",
    "other/a.ts": "export function price() { return 999; }\n",
    "wrong.ts": "import { price } from './other/a';\nprice();\n",
  });
  commit();
  await write("lib/a.ts", "import { x } from './b';\nexport function price() { return x * 2; }\n");
  await write("not-selected.ts", "import { price } from './lib/a';\nignore(price());\n");
  const hash = commit();
  await write("page.tsx", "import { price } from './lib/a.js';\nNEWER_COMMIT();\n");
  commit();
  await write("lib/b.ts", "export const x = 500;\n");
  const snap = await capture({
    root, ref: hash.slice(0, 9), paths: ["lib/a.ts"], buffers: { "test/test.ts": "UNSAVED\n" },
  });
  assert.equal(snap.revision, hash);
  assert.equal(snap.stats.files, 1);
  assert.deepEqual(snap.files.map((f) => f.path).sort(), ["lib/a.ts", "lib/b.ts", "page.tsx", "test/test.ts"]);
  assert.match(formatSource(snap.files), /1: export const x = 100/);
  assert.doesNotMatch(JSON.stringify(snap), /NEWER_COMMIT|UNSAVED|500;|ignore\(|999;/);
  assert.match(snap.diff, /-2: export function price\(\).*return x;/);
});

test("includes an unchanged caller in a live hunk, never mixes a virtual hunk with the current checkout", async (t) => {
  const { root, commit } = await repo(t, {
    "price.js": "exports.price = 3;\n", "view.js": "const m = require('./price');\nshow(m.price);\n",
  });
  commit();
  const hunk = { filePath: "price.js", text: "exports.price = 2;\n",
    diff: "@@ -1 +1 @@\n-exports.price = 1;\n+exports.price = 2;" };
  const live = await capture({ root, hunk });
  assert.match(formatSource(live.files), /show\(m.price\)/);
  const old = await capture({ root, hunk: { ...hunk, historical: true } });
  assert.equal(old.revision, "VIRTUAL");
  assert.equal(old.files.length, 1);
  assert.doesNotMatch(JSON.stringify(old), /view.js|price = 3/);
  assert.match(formatSource(old.files), /1: exports.price = 2/);
});

test("omits sensitive, binary, generated and ignored files and rejects unsafe paths", async (t) => {
  const { root, git, commit, write } = await repo(t, {
    ".gitignore": "ignored.js\n", ".env.local": "API_KEY=SKIP_ME\n", "cache/file.bin": Buffer.from([0, 1]),
    "id_rsa": "PRIVATE\n", "assets/app.min.js": "SKIP_ME\n", "package-lock.json": "SKIP_ME\n",
    "ignored.js": "SKIP_ME\n", "ok.ts": "export const n = 1;\n",
    "creds.ts": "const apiKey = '" + "sk-" + "z".repeat(32) + "';\n",
    "alt.cfg": "OPENAI_API_KEY=SKIP_ME_0987\n",
    "alt.ts": 'const AUTH_TOKEN = "SKIP_ME_0987";\n',
    "more.ts": "SKIP_ME\0\n",
  });
  await fs.symlink("ignored.js", path.join(root, "link.ts"));
  const hash = commit();
  assert.doesNotMatch(JSON.stringify(await capture({ root, ref: hash })), /SKIP_ME|PRIVATE|zzzzz|link\.ts|file.bin/);
  await write("ok.ts", "export const n = 2;\n");
  await fs.symlink(root, path.join(root, "via"));
  for (const p of ["/tmp/x.ts", "a/../b", "../x", "a\\..\\b", "a//b", ".git/config", "C:/X.js", ".env"]) {
    assert.equal(isAllowedPath(p), false);
  }
  for (const p of ["via/ignored.js", "link.ts", ".env.local", "ignored.js", "../secret.js"]) {
    await assert.rejects(capture({ root, paths: [p], buffers: { [p]: "SKIP_ME" } }));
  }
  await assert.rejects(capture({ root: path.join(root, "cache"), ref: hash }));
  git("add", "ok.ts");
});

test("counts numbered source and Diff together and retains anchors near distant changes", async (t) => {
  const lines = Array.from({ length: 1000 }, (_, i) => `a line ${i + 1}`);
  const { root, commit, write } = await repo(t, { "large.txt": lines.join("\n") });
  commit();
  lines[892] = "new line";
  await write("large.txt", lines.join("\n"));
  const plan = await readingPlan();
  for (const budget of [256, 1200, 5000]) {
    const snap = await capture({ root, plan:{ ...plan, characters:budget } });
    assert.equal(snap.truncated, true);
    assert.ok(snap.diff.length + formatSource(snap.files, true).length <= budget);
    assert.match(formatSource(snap.files), /893: new line/);
  }
  await write("large.txt", "X".repeat(50000) + "\nother\n");
  const snap = await capture({ root, plan:{ ...plan, characters:1000 } });
  assert.ok(snap.diff.length <= 1000 && snap.files.length === 1);
  assert.match(formatSource(snap.files), /1: XXXXX/);
  assert.ok(snap.diff.length + formatSource(snap.files, true).length <= 1000);
  assert.equal(snap.truncated, true);
});

test("compares a merge to its first parent and retains all separated hunks", async t => {
  const lines = Array.from({ length: 40 }, (_, n) => String(n));
  const { root, commit, write, git } = await repo(t, { "a.py": lines.join("\n") });
  const base = commit();
  git("checkout", "-qb", "other");
  lines[0] = "begin()";
  lines[37] = "end()";
  await write("a.py", lines.join("\n"));
  commit();
  git("checkout", "-qb", "ours", base);
  await write("first-parent-only.js", "hello();");
  commit();
  git("merge", "-q", "--no-edit", "other");
  const merge = git("rev-parse", "HEAD");
  const snap = await capture({ root, ref: merge });
  assert.deepEqual(snap.stats, { files: 1, additions: 2, deletions: 2 });
  assert.equal(snap.diff.match(/^@@ /gm).length, 2);
  assert.match(formatSource(snap.files), /1: begin\(\)[\s\S]+38: end\(\)/);
  assert.doesNotMatch(JSON.stringify(snap), /first-parent-only|hello\(\)/);
});

test("uses preimage evidence on a hunk deleting the entire document", async t => {
  const { root, write, commit } = await repo(t, { "x.py": "action()\n" });
  commit();
  await write("x.py", "");
  const snap = await capture({ root, hunk: { filePath: "x.py", text: "", diff: "@@ -1 +0,0 @@\n-action()" } });
  assert.equal(snap.files[0].side, "before");
  assert.match(formatSource(snap.files), /1: action\(\)/);
  assert.deepEqual(snap.stats, { files: 1, additions: 0, deletions: 1 });
});

test("a dotted lookup name is distinguishable from a stored credential", () => {
  const { safeText } = require("../src/capture");
  const lookup = 'const SESSION_SECRET = "sampleExtension.session";\nawait ctx.secrets.get(SESSION_SECRET);';
  assert.equal(safeText(lookup), true);
  assert.equal(safeText('const SESSION_SECRET = "sampleExtension.session";'), false);
  assert.equal(safeText(lookup + '\nconst apiKey = "should_be_ignored";'), false);
  assert.equal(safeText(lookup.replace("sampleExtension.session", "MARKER_123456789")), false);
});

test("separates staged, unstaged and combined views, including deletions and staged-only imports", async t => {
  const { root, write, git, commit } = await repo(t, {
    "count.ts": "export const count = 1;\n",
    "entry.js": "import {count} from './count';\nprint(count);\n",
    "old.ts": "gone();\n",
  });
  commit();
  await write("count.ts", "export const count = 2;\n");
  await write("new.ts", "added();\n");
  await write("old.ts", null);
  git("add", "-A");
  await write("new.ts", null);
  await write("fresh.ts", "fresh();\n");
  await write("entry.js", "changedAfterStaging();\n");
  await write("count.ts", "export const count = 3;\n");
  const buffers = { "count.ts": "export const count = 4;\n" };
  assert.deepEqual(await listChangeDetails(root, "INDEX", buffers), [
    { path: "count.ts", status: "M" }, { path: "new.ts", status: "A" }, { path: "old.ts", status: "D" },
  ]);
  const staged = await capture({ root, ref: "INDEX", buffers });
  assert.equal(staged.revision, "INDEX");
  assert.match(staged.diff, /-1: export const count = 1;\n\+1: export const count = 2;/);
  assert.match(formatSource(staged.files), /print\(count\);/);
  assert.doesNotMatch(JSON.stringify(staged), /changedAfterStaging|fresh\(\)|count = [34]/);
  assert.deepEqual(await listChanges(root, "UNSTAGED", buffers), ["count.ts", "entry.js", "fresh.ts", "new.ts"]);
  const working = await capture({ root, ref: "UNSTAGED", buffers });
  assert.equal(working.revision, "UNSTAGED");
  assert.match(working.diff, /-1: export const count = 2;\n\+1: export const count = 4;/);
  assert.equal(working.files.find(f => f.path === "new.ts").side, "before");
  assert.match(working.diff, /-1: added\(\);/);
  assert.doesNotMatch(working.diff, /gone\(\)|count = [13]/);
  const combined = await capture({ root, buffers });
  assert.match(combined.diff, /-1: export const count = 1;\n\+1: export const count = 4;/);
  assert.match(combined.diff, /-1: gone\(\);/);
  assert.doesNotMatch(combined.diff, /added\(\)|count = [23]/);
});

test("new repositories can explain staged and unstaged additions without HEAD", async t => {
  const { root, write, git } = await repo(t, { "new.js": "first();\n" });
  git("add", "new.js");
  await write("new.js", "second();\n");
  assert.match((await capture({ root, ref: "INDEX" })).diff, /\+1: first\(\);/);
  assert.match((await capture({ root, ref: "UNSTAGED" })).diff, /-1: first\(\);\n\+1: second\(\);/);
  assert.match((await capture({ root })).diff, /\+1: second\(\);/);
});

test("reports pure renames once, preserves old and new paths and rechecks unsaved content", async t => {
  const { root, git, commit } = await repo(t, { "old name.ts": "export const value = 42;\n" });
  commit();
  git("mv", "old name.ts", "新文件.ts");
  const moved = { oldPath: "old name.ts", path: "新文件.ts", unchanged: true };
  for (const ref of ["INDEX", "WORKTREE"]) {
    assert.deepEqual(await listChangeDetails(root, ref), [{ ...moved, status: "R" }]);
    assert.deepEqual(await listChanges(root, ref), ["新文件.ts"]);
    const snap = await capture({ root, ref, paths: ["old name.ts", "新文件.ts"] });
    assert.deepEqual(snap.stats, { files: 1, additions: 0, deletions: 0 });
    assert.deepEqual(snap.coverage.renames, [moved]);
    assert.equal(snap.coverage.total, 1);
    assert.equal(snap.truncated, false);
    assert.match(snap.localLesson.summary, /old name\.ts.*新文件\.ts/);
  }
  const unsaved = await capture({ root, buffers: { "新文件.ts": "export const value = 7;\n" } });
  assert.equal(unsaved.localLesson, undefined);
  assert.deepEqual(unsaved.stats, { files: 1, additions: 1, deletions: 1 });
  assert.deepEqual(unsaved.coverage.renames, [{ ...moved, unchanged: false }]);
  const ref = commit();
  assert.deepEqual((await capture({ root, ref, paths: [moved.oldPath] })).coverage.renames, [moved]);
});

test("a rename plus edits only counts the edits, and never leaks a sensitive source path", async t => {
  const lines = Array.from({ length: 30 }, (_, i) => "line " + i);
  const { root, git, commit, write } = await repo(t, {
    "old.js": lines.join("\n"), ".env": "NEVER_SHARE_SOURCE\n",
  });
  commit();
  git("mv", "old.js", "new.js");
  git("mv", ".env", "plain.js");
  lines[19] = "changed";
  await write("new.js", lines.join("\n"));
  const ref = commit();
  const snap = await capture({ root, ref });
  assert.deepEqual(snap.stats, { files: 1, additions: 1, deletions: 1 });
  assert.match(snap.diff, /--- a\/old.js\n\+\+\+ b\/new.js/);
  assert.deepEqual(snap.coverage.renames, [{ oldPath: "old.js", path: "new.js", unchanged: false }]);
  assert.equal(snap.coverage.skipped, 1);
  assert.doesNotMatch(JSON.stringify(snap), /NEVER_SHARE_SOURCE|\.env|plain\.js/);
  await assert.rejects(capture({ root, ref, paths: ["plain.js"] }));
});

test("coverage accounts for each requested file and permits another batch of a large commit", async t => {
  const docs = Object.fromEntries(Array.from({ length: 44 }, (_, i) => ["docs/" + i + ".md", "document " + i]));
  const { root, commit } = await repo(t, {
    ...docs, "src/z.ts": "export function foo() {return 7;}\n", "test/z.ts": "import {foo} from '../src/z';\nfoo();\n",
    "image.png": "ignored", "yarn.lock": "generated",
  });
  const ref = commit();
  const plan = await readingPlan({get:key=>key==="readingMode" ? "quick" : undefined});
  const first = await capture({ root, ref, plan });
  const { full, partial, omitted, skipped, total } = first.coverage;
  assert.equal(total, 48);
  assert.equal(skipped, 2);
  assert.equal(omitted.length, 6);
  assert.equal(full.length + partial.length + omitted.length + skipped, total);
  assert.ok(full.includes("src/z.ts") && full.includes("test/z.ts"));
  assert.equal(first.truncated, true);
  const more = await capture({ root, ref, paths: omitted });
  assert.equal(more.coverage.total, 6);
  assert.equal(more.truncated, false);
  assert.deepEqual(more.coverage.full.toSorted(), omitted.toSorted());
  assert.equal(new Set([...full, ...more.coverage.full]).size, 46);
});

test("clipped patches retain the changed lines even after large context or deleted blocks", async t => {
  const { root, write, commit } = await repo(t, {
    "context.ts": "a".repeat(5000) + "\nold\n",
    "rewrite.ts": "deleted\n".repeat(900),
  });
  commit();
  await write("context.ts", "a".repeat(5000) + "\ncontext_target\n");
  await write("rewrite.ts", "rewrite_target\n");
  const snap = await capture({ root, plan:{ ...await readingPlan(), characters:650 } });
  assert.match(snap.diff, /\+2: context_target/);
  assert.match(snap.diff, /\+1: rewrite_target/);
  assert.ok(snap.diff.length <= 500 && snap.diff.length + formatSource(snap.files, true).length <= 650);
  assert.deepEqual(snap.coverage.diffPartial.toSorted(), ["context.ts", "rewrite.ts"]);
  assert.deepEqual(snap.coverage.sourcePartial, ["context.ts"]);
  assert.deepEqual(snap.coverage.partial.toSorted(), ["context.ts", "rewrite.ts"]);
  assert.equal(snap.coverage.full.length, 0);
});

test("suggests only changed relative dependencies and real callers for the requested snapshot", async t => {
  const { root, git, commit, write } = await repo(t, {
    "src/value.ts": "export const n = 1;\n",
    "src/price.ts": "export function total() {return 1;}\n",
    "stable.js": "const {total} = require('./src/price');\nprint(total());\n",
    "leak.js": 'const password = "not_for_this_request";\n',
  });
  commit();
  await write("src/value.ts", "export const n = 2;\n");
  await write("src/price.ts", "import {n} from './value';\nexport function total() {return n;}\n");
  await write("test.ts", "import {total} from './src/price.js';\nexpect(total());\n");
  await write("src/Page.tsx", "import {total} from './price';\nshow(total());\n");
  await write("wrong.ts", "import {total} from './other/price';\nshow(total());\n");
  await write("leak.js", "import {total} from './src/price';\n");
  await write("secret.js", "import {total} from './src/price';\nconst password='never_share_this';\n");
  const ref = commit();
  await write("test.ts", "noLongerRelevant();\n");
  await write("src/price.ts", "export function total() {return 99;}\n");
  await write("more.ts", "import {total} from './src/price';\n");
  git("add", "src/price.ts", "more.ts");
  const buffers = { "test.ts": "import {total} from './src/price';\ncheck(total());\n" };
  const paths = ["src/price.ts"];
  const result = await listRelatedChanges(root, ref, paths, buffers);
  assert.equal(result[0], "test.ts");
  assert.deepEqual(result.toSorted(), ["src/Page.tsx", "src/value.ts", "test.ts"]);
  assert.deepEqual(await listRelatedChanges(root, "INDEX", paths, buffers), ["more.ts"]);
  assert.deepEqual(await listRelatedChanges(root, "WORKTREE", paths, buffers), ["test.ts", "more.ts"]);
  assert.deepEqual(await listRelatedChanges(root, "WORKTREE", [...paths, ...result, "more.ts"], buffers), []);
  assert.deepEqual(await listRelatedChanges(root, ref, ["src/price.ts", "test.ts", "src/Page.tsx"]), ["src/value.ts"]);
  const snap = await capture({ root, ref, paths });
  assert.deepEqual(snap.files.map(item => item.path), ["src/price.ts", "stable.js"]);
});

test("no filtered file can re-enter as an import or a hunk", async t => {
  const { root, git, commit, write } = await repo(t, { ".env": "NEVER_SENT\n", "safe.js": "old\n" });
  commit();
  git("mv", ".env", "plain.js");
  await write("safe.js", "import './plain';\n");
  const snap = await capture({ root, paths: ["safe.js"] });
  assert.doesNotMatch(formatSource(snap.files), /NEVER_SENT/);
  await assert.rejects(capture({ root, hunk: { filePath: "plain.js", text: "NEVER_SENT\n", diff: "@@ -0,0 +1 @@\n+NEVER_SENT" } }));
});

test("keeps the changed test assertion, usage and definition in tight multi-file snapshots", async t => {
  const pad = "// padding for unrelated logic\n".repeat(300);
  const { root, write, commit } = await repo(t, {
    "checks.ts": "import {fee} from './price';\nassert(fee(5));\n" + pad,
  });
  commit();
  await write("lib/price.ts", pad + "export function fee(count) {\n  return count ? 3 : 0;\n}\n");
  await write("view.ts", "import {fee} from './lib/price';\n" + pad + "render(fee(10));\n");
  await write("checks.ts", "import {fee} from './lib/price';\nassert(fee(5));\n" + pad + "assert.equal(fee(0), 0);\n");
  const ref = commit();
  const snap = await capture({ root, ref, plan:{ ...await readingPlan(), characters:1120 } });
  const text = formatSource(snap.files);
  assert.ok(text.includes("return count ? 3 : 0;"));
  assert.ok(text.includes("render(fee(10));"));
  assert.ok(text.includes("assert.equal(fee(0), 0);"));
  assert.ok(formatSource(snap.files, true).length + snap.diff.length <= 1120 && snap.diff.length <= 850);
});

test("history shows the actual base for root, ordinary and merge commits",async t=>{
  const {root,git,write,commit} = await repo(t,{"start.txt":"first"});
  const initial=commit();
  assert.match((await capture({root,ref:initial})).label,/首次提交/);
  const branch=git("branch","--show-current");
  git("checkout","-qb","test-feature");
  await write("feature.txt","new");
  const next=commit();
  const change=await capture({root,ref:next});
  assert.ok(change.label.includes(initial.slice(0,8)+" → "+next.slice(0,8)));
  git("checkout","-q",branch);
  await write("main.txt","main");
  const base=commit();
  git("merge","-q","--no-ff","-m","merge","test-feature");
  const tip=git("rev-parse","HEAD");
  const merged=await capture({root,ref:tip});
  assert.ok(merged.label.includes(base.slice(0,8)+" → "+tip.slice(0,8)));
  assert.match(merged.label,/合并前/);
  assert.deepEqual(merged.coverage.full,["feature.txt"]);
  const history = await require("../src/versions").commitHistory(root);
  for (const snap of [merged, change]) {
    assert(history.find(i => i.ref === snap.revision).description.includes(snap.label));
  }
  assert.match(history.find(i=>i.ref===initial).description,/首次提交/);
});
