const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { Library, Study } = require("../src/study");

async function windows(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "lesson-windows-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const calls = [];
  async function open() {
    const library = new Library(root, "same-repo");
    assert.equal(await library.load(), 0);
    return new Study(library, {
      publish() {},
      prepare: async () => ({ files: [], revision: "WORKTREE" }),
      generate: async ({ action, question }) => {
        if (action === "lesson") return { title: "test", tour: [] };
        calls.push(question);
        return { answer: "answer", refs: [] };
      },
    });
  }
  const a = await open();
  await a.run("lesson");
  return { a, b: await open(), open, calls };
}

test("two windows cannot overwrite confirmed questions; retry appends after refresh", async t => {
  const { a, b, open, calls } = await windows(t);
  await a.run("ask", { question: "first" });
  await b.run("ask", { question: "second" });
  assert.match(b.error, /另一个窗口更改/);
  assert.deepEqual(calls, ["first"]);
  await b.retry();
  assert.deepEqual((await open()).active.messages.map(m => m.question), ["first", "second"]);
  await assert.rejects(a.remove(a.id), /另一个窗口更改/);
  assert.equal((await open()).active.messages.length, 2);
});

test("deletion blocks stale sends and late model results cannot resurrect a lesson", async t => {
  const { a, b, open, calls } = await windows(t);
  const c = await open();
  b.generate = async () => {
    await a.remove(a.id);
    return { answer: "late", refs: [] };
  };
  await b.run("ask", { question: "in flight" });
  await c.run("ask", { question: "after deletion" });
  assert.deepEqual(calls, []);
  assert.match(b.notice, /另一个窗口删除/);
  assert.match(c.notice, /另一个窗口删除/);
  assert.equal((await open()).active, undefined);
  assert.deepEqual(await fs.readdir(a.library.dir), []);
});

test("concurrent writers keep one complete result and abandoned locks recover", async t => {
  const { a, b, open } = await windows(t);
  const file = path.join(a.library.dir, a.id + ".json");
  const lock = file + ".lock";
  await fs.mkdir(lock);
  await fs.writeFile(path.join(lock, "2147483647-abandoned"), "");
  await a.run("ask", { question: "after crash" });
  assert.equal(a.error, "");
  const c = await open();
  await Promise.all([a, c].map((study, i) => study.run("ask", { question: String(i) })));
  const messages = (await open()).active.messages;
  assert.equal(messages.length, 2);
  assert.equal(messages[0].question, "after crash");
  assert.equal([a, c].filter(study => !!study.error).length, 1);
  assert.deepEqual(await fs.readdir(b.library.dir), [a.id + ".json"]);
});
