const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { execFileSync } = require("node:child_process");
const { historicalOptions, commitHistory, gitRef } = require("../src/versions");

test("single git document can point to the added file or the following deletion; keep both choices", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "diff-history-"));
  t.after(() => fs.rm(root, {recursive:true, force:true}));
  const git = (...args) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "user.email=a@example.test",
    "-c", "user.name=A", "-c","commit.gpgsign=false", ...args], {cwd:root,encoding:"utf8"}).trim();
  git("init","-q");
  const file = "thing [a].ts";
  await fs.writeFile(path.join(root,file),"original");
  git("add",".");git("commit","-qm","create");
  const a = git("rev-parse","HEAD");
  await fs.unlink(path.join(root,file));git("commit","-qam","remove");
  const b = git("rev-parse","HEAD");
  const choices = await historicalOptions(root,file,a);
  assert.deepEqual(choices.map(c=>c.ref), [b,a]);
  assert.deepEqual((await commitHistory(root,file)).map(c=>c.label), ["remove","create"]);
  assert((await commitHistory(root,file))[0].description.includes(a.slice(0,8)+" → "+b.slice(0,8)));
  assert.deepEqual(await historicalOptions(root,file,"--help"), []);
  assert.equal(gitRef({scheme:"git",query:JSON.stringify({ref:""})}),"");
  assert.equal(gitRef({scheme:"git",query:"invalid"}),undefined);
});
