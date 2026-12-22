const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { generateCodex } = require("../src/codex");

const prompt = "测试含空格、换行\n$(false) 和引号'的原样传递";
const schema = { type: "object", properties: { answer: { type: "string" } } };

// The fixture is not in the request's sandbox directory. It can observe both
// processes without persisting the prompt or any real credentials.
async function fixture(t, { login = "Logged in using ChatGPT", failure, wait = false } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "codex 模拟-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const executable = path.join(dir, "mock codex.js");
  const log = path.join(dir, "calls");
  await fs.writeFile(executable, `#!/usr/bin/env node
    const fs = require("node:fs");
    const args = process.argv.slice(2);
    const login = args.includes("login");
    const event = {args, cwd:process.cwd(), envNames:Object.keys(process.env)};
    if (!login) {
      event.schema = JSON.parse(fs.readFileSync(args[args.indexOf("--output-schema") + 1]));
      event.match = fs.readFileSync(0, "utf8") === ${JSON.stringify(prompt)};
    }
    fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(event) + "\\n");
    if (login) {
      console.error(${JSON.stringify(login)});
    } else if (${!!failure}) {
      console.error(${JSON.stringify(failure)});
      process.exitCode = 1;
    } else if (${wait}) {
      setInterval(() => {}, 10_000);
    } else {
      console.log(JSON.stringify({answer: "ok"}));
    }
  `, { mode: 0o700 });
  const calls = async () => (await fs.readFile(log, "utf8")).trim().split("\n").map(JSON.parse);
  const generate = (options) => generateCodex({ prompt, schema, executable, ...options });
  return { calls, generate, dir };
}

test("Codex reuses ChatGPT auth in an ephemeral read-only directory without API keys", async (t) => {
  const { calls, generate } = await fixture(t);
  for (const key of ["OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL", "CODEX_ACCESS_TOKEN", "OTHER_SECRET"]) {
    const original = process.env[key];
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
    process.env[key] = "simulated-secret";
  }
  assert.deepEqual(JSON.parse(await generate({ model: "demo-model", effort: "low" })), { answer: "ok" });
  const entries = await calls();
  assert.equal(entries.length, 2);
  const [login, exec] = entries;
  assert.ok(login.args.includes("login") && login.args.includes("status"));
  for (const entry of entries) {
    assert.ok(!entry.envNames.some(key => /API_KEY|OTHER_SECRET|OPENAI_BASE_URL|ACCESS_TOKEN/.test(key)));
    assert.ok(!entry.args.includes(prompt));
    assert.notEqual(entry.cwd, process.cwd());
    await assert.rejects(fs.stat(entry.cwd), { code: "ENOENT" });
  }
  assert.ok(exec.match);
  assert.deepEqual(exec.schema, schema);
  for (const arg of ["exec", "--ignore-user-config", "--ephemeral", "--sandbox", "read-only", "demo-model", "-"]) {
    assert.ok(exec.args.includes(arg), arg);
  }
});

test("missing CLI and non-ChatGPT authentication fail closed without exposing diagnostics", async (t) => {
  const { generate, calls, dir } = await fixture(t, { login: "Logged in using API key - PRIVATE" });
  await assert.rejects(generate({ executable: path.join(dir, "missing") }), /找不到|未找到/);
  await assert.rejects(generate(), (e) => /ChatGPT/.test(e.message) && !e.message.includes("PRIVATE"));
  assert.equal((await calls()).length, 1);
});

test("Codex quota failures map to useful, redacted errors", async (t) => {
  const { generate, calls } = await fixture(t, { failure: "usage_limit_reached PRIVATE" });
  await assert.rejects(generate(), (e) => /额度/.test(e.message) && !e.message.includes("PRIVATE"));
  const [, exec] = await calls();
  await assert.rejects(fs.stat(exec.cwd), { code: "ENOENT" });
});

test("Codex enforces a timeout even if the CLI stops responding", async (t) => {
  const { generate } = await fixture(t, { wait: true });
  await assert.rejects(generate({ timeoutMs: 350 }), /超时/);
});

test("cancelling a request kills the CLI and removes temporary files", async (t) => {
  const { generate, calls } = await fixture(t, { wait: true });
  const controller = new AbortController();
  const done = assert.rejects(generate({ signal: controller.signal, timeoutMs: 5000 }), { name: "AbortError" });
  for (let n = 0; n < 100; n++) {
    if ((await calls().catch(() => [])).length === 2) break;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  controller.abort();
  await done;
  const [, exec] = await calls();
  await assert.rejects(fs.stat(exec.cwd), { code: "ENOENT" });
  await assert.rejects(generate({ signal: controller.signal }), { name: "AbortError" });
  assert.equal((await calls()).length, 2);
});

test("using the Codex default omits the effort override",async t=>{
  const {generate,calls}=await fixture(t);
  await generate({});
  assert(!(await calls()).at(-1).args.some(s=>s.startsWith("model_reasoning_effort=")));
});
