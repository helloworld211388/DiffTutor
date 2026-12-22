// node scripts/offline.js <evidence-directory> [candidate.vsix]
// Uses only disposable Git repos, a synthetic VS Code host and a local fake CLI.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");

const out = path.resolve(process.argv[2]);
const archive = path.resolve(process.argv[3] || path.join(__dirname, "..",
  "git-diff-explainer-" + require("../package.json").version + ".vsix"));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "explainer-offline-")));
const ext = path.join(tmp, "extension"), storage = path.join(tmp, "storage");
const callsFile = path.join(tmp, "cli.jsonl"), bin = path.join(tmp, "mock codex.js");
const read = file => fs.readFileSync(file, "utf8");
const sha = data => createHash("sha256").update(data).digest("hex");
const calls = () => fs.existsSync(callsFile) ? read(callsFile).trim().split("\n").map(JSON.parse) : [];
const counts = { secretStorageReads: 0, keyPrompts: 0, proxyRequests: 0 };
const commands = {}, logs = [], states = [];
let root, provider, saved, receive;

function repo(name, files) {
  root = path.join(tmp, name);
  fs.mkdirSync(root);
  git("init", "-q");
  for (const [file, data] of Object.entries(files)) write(file, data);
  git("add", "-A");
  git("commit", "-qm", "initial");
}

function git(...args) {
  return execFileSync("git", ["-c", "user.email=test@example.invalid", "-c", "user.name=Test",
    "-c", "core.hooksPath=/dev/null", ...args], { cwd: root, encoding: "utf8" }).trim();
}

function write(name, data) {
  const file = path.join(root, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
}

function document(name, text, ref) {
  const file = path.join(root, name);
  const uri = { scheme: ref ? "git" : "file", fsPath: file, query: JSON.stringify({ path: file, ref }),
    toString: () => (ref || "file") + ":" + file, text };
  return { uri, lineCount: text.split("\n").length, getText: () => text, version: 1, isDirty: true };
}

const noop = () => {};
const tabs = [];
const documents = [];
let settings;
async function activate() {
  settings = { codexPath: bin };
  const defaults = Object.assign({}, ...[require(path.join(ext, "package.json")).contributes.configuration].flat().map(g => g.properties));
  const folder = () => ({ uri: { fsPath: root } });
  const log = value => logs.push(value);
  const mock = {
    env: { language: "zh-cn" },
    Range: class { constructor(line) { this.line = line; } },
    CodeLens: class { constructor(range, command) { Object.assign(this, { range, command }); } },
    TabInputTextDiff: class {}, EventEmitter: class { fire() {} },
    Uri: { file: fsPath => ({ fsPath }), joinPath: path.join }, ViewColumn: {},
    commands: { registerCommand: (name, fn) => { commands[name.split(".").at(-1)] = fn; } },
    languages: { registerCodeLensProvider: (_, p) => { provider = p; } },
    workspace: {
      textDocuments: documents, get workspaceFolders() { return [folder()]; }, getWorkspaceFolder: folder,
      getConfiguration: section => ({ get: key => settings[key] ?? defaults[section + "." + key]?.default,
        inspect: () => undefined }),
      registerTextDocumentContentProvider: noop, onDidCloseTextDocument: noop, onDidChangeConfiguration: noop,
      onDidSaveTextDocument: fn => { saved = fn; }, openTextDocument: uri => ({ getText: () => uri.text }),
    },
    window: {
      createOutputChannel: () => ({ info: log, warn: log, appendLine: log }),
      tabGroups: { all: [{ tabs }], onDidChangeTabs: noop }, onDidChangeActiveTextEditor: noop,
      showErrorMessage: message => { throw Error(message); }, showInputBox: () => { counts.keyPrompts++; },
      createWebviewPanel: () => ({ active: true, onDidDispose: noop, webview: {
        asWebviewUri: String, onDidReceiveMessage: fn => { receive = fn; },
        postMessage: msg => states.push(msg.state),
      } }),
    },
  };
  const load = Module._load;
  Module._load = function (id, ...rest) { return id === "vscode" ? mock : load.call(this, id, ...rest); };
  try {
    await require(path.join(ext, "src/extension")).activate({
      globalState: { get: noop, update: noop },
      subscriptions: [], extensionUri: ext, globalStorageUri: { fsPath: storage },
      secrets: { get: () => { counts.secretStorageReads++; return "NEVER_SEND_SECRET_STORAGE"; } },
    });
  } finally { Module._load = load; }
  return mock;
}

async function lenses(mock) {
  const rows = Array.from({ length: 20 }, (_, n) => "row" + n);
  repo("lenses", { "delete.ts": "a\nb\n", "multi.ts": rows.join("\n"), "staged.ts": "HEAD",
    "unsaved.ts": "disk", "old.ts": "version1", "same.ts": "no change" });
  const first = git("rev-parse", "HEAD");
  write("old.ts", "version2");
  git("commit", "-qam", "second");
  const second = git("rev-parse", "HEAD");
  write("old.ts", "unrelated working tree");
  fs.unlinkSync(path.join(root, "delete.ts"));
  write("added.ts", "new\nlines");
  write("staged.ts", "index");
  git("add", "added.ts", "staged.ts");
  write("staged.ts", "worktree");
  write("fresh.ts", "untracked");
  rows[1] = "two";
  rows[18] = "nineteen";
  write("multi.ts", rows.join("\n"));
  const original = document("old.ts", git("show", first + ":old.ts"), first);
  const modified = document("old.ts", git("show", second + ":old.ts"), second);
  tabs.push({ input: Object.assign(new mock.TabInputTextDiff(), { original: original.uri, modified: modified.uri }) });
  const results = {};
  for (const [file, text, expected] of [
    ["added.ts", "new\nlines", [[1, "+new", "+lines"]]],
    ["delete.ts", "", [[1, "-a", "-b"]]],
    ["multi.ts", rows.join("\n"), [[2, "-row1", "+two"], [19, "-row18", "+nineteen"]]],
    ["staged.ts", "worktree", [[1, "-HEAD", "+worktree"]]],
    ["fresh.ts", "untracked", [[1, "+untracked"]]],
    ["unsaved.ts", "buffer", [[1, "-disk", "+buffer"]]],
    ["old.ts", null, [[1, "-version1", "+version2"]]],
    ["same.ts", "no change", []],
  ]) {
    const doc = text === null ? modified : document(file, text);
    const found = await provider.provideCodeLenses(doc);
    const actual = found.map(({ range, command }) => {
      assert.ok(range.line >= 0 && range.line < doc.lineCount);
      return [range.line + 1, ...command.arguments[0].hunk.diff.split("\n").filter(row => /^[+-]/.test(row))];
    });
    assert.deepEqual(actual, expected, file);
    results[file] = { expected, actual };
  }
  return results;
}

function fakeCli() {
  fs.writeFileSync(bin, [
    "#!/usr/bin/env node",
    "const fs = require('node:fs');",
    "const login = process.argv.includes('login');",
    "const prompt = login ? '' : fs.readFileSync(0, 'utf8');",
    "const schema = login ? '' : fs.readFileSync(process.argv[process.argv.indexOf('--output-schema') + 1], 'utf8');",
    "const event = {login, prompt, schema, env: process.env};",
    "fs.appendFileSync(" + JSON.stringify(callsFile) + ", JSON.stringify(event) + '\\n');",
    "if (login) console.error(fs.existsSync(__filename+'.blocked') ? 'Logged in using API key NEVER_SEND_DIAGNOSTIC' : 'Logged in using ChatGPT');",
    "else {",
    "  const [_, line] = prompt.match(/^[+ ]?(\\d+): .*TARGET/m);",
    "  const step = {path: 'demo.ts', line: Number(line), startLine:+line, endLine:+line, role:'core', side:'after', syntax:{term:'表达式',meaning:'目标语句'}, title: '检查', body: '目标语句'};",
    "  console.log(JSON.stringify({title:'示例',summary:'目标行为',concept:'表达式',why:'求值',tour:[step],takeaways:['回看代码']}));",
    "}",
  ].join("\n"), { mode: 0o700 });
}

async function request(name, before, after, truncated) {
  repo(name, { "demo.ts": before, ".gitignore": "ignored.ts\n" });
  write("demo.ts", after);
  if (name === "privacy") {
    write(".env.local", "KEY=NEVER_SEND_DOTENV");
    write("ignored.ts", "NEVER_SEND_IGNORED");
    write("dist/main.js", "NEVER_SEND_GENERATED");
    write("creds.ts", "const apiKey = 'sk-NEVER_SEND_SYNTHETIC_TOKEN_1234';");
    documents.push(document("../other/other.ts", "NEVER_SEND_OTHER_PROJECT"));
  }
  await commands.workspace();
  const state = states.at(-1);
  assert.equal(state.error, "", name + " " + state.error);
  const { active } = state;
  const { digest } = require(path.join(ext, "src/study"));
  const { formatSource } = require(path.join(ext, "src/capture"));
  const history = read(path.join(storage, "history-v2", digest(root), active.id + ".json"));
  const { snapshot } = JSON.parse(history);
  const source = formatSource(snapshot.files, true);
  const { prompt, schema } = calls().at(-1);
  assert.ok(prompt.includes(source) && prompt.includes(snapshot.diff));
  assert.ok(snapshot.diff.includes("TARGET") && active.lesson.tour[0].lines[0].includes("TARGET"));
  assert.equal(active.characters, source.length + snapshot.diff.length);
  const { used, codeTokens, inputTokens, characters } = active.reading;
  const { tokens } = require(path.join(ext, "src/budget"));
  assert.equal(used, tokens(source + "\nDiff\n" + snapshot.diff));
  assert.ok(active.characters <= characters && used <= codeTokens);
  assert.ok(tokens(prompt) + tokens(schema) <= inputTokens);
  assert.equal(active.truncated, truncated);
  assert.equal(prompt.includes("材料已截断"), truncated);
  assert.ok(!/NEVER_SEND/.test(JSON.stringify([calls(), history, logs, states])));
  return { codeTokens, usedTokens: used, inputTokens, characters: active.characters, diff: snapshot.diff.length,
    source: source.length, prompt: prompt.length, schema: schema.length, promptPlusSchema: prompt.length + schema.length,
    promptBytes: Buffer.byteLength(prompt), truncated, targetLine: active.lesson.tour[0].line };
}

async function main() {
  process.env = { PATH: process.env.PATH, HOME: tmp, TMPDIR: tmp, GIT_CONFIG_NOSYSTEM: "1",
    OPENAI_API_KEY: "NEVER_SEND_OPENAI", CODEX_API_KEY: "NEVER_SEND_CODEX",
    OPENAI_BASE_URL: "http://127.0.0.1:1/NEVER_SEND_PROXY" };
  global.fetch = async () => { counts.proxyRequests++; throw Error("Unexpected API request"); };
  execFileSync("unzip", ["-q", archive, "extension/*", "-d", tmp]);
  fakeCli();
  const mock = await activate();
  const D02 = await lenses(mock);
  await commands.open();
  await receive({ type: "ready" });
  saved();
  assert.equal(calls().length, 0);
  const privacy = await request("privacy", "old", "TARGET", false);
  fs.writeFileSync(bin + ".blocked", "");
  await receive({ type: "workspace" });
  assert.match(states.at(-1).error, /ChatGPT/);
  fs.unlinkSync(bin + ".blocked");
  assert.deepEqual(calls().map(c => c.login), [true, false, true]);
  assert.ok(!/NEVER_SEND/.test(JSON.stringify([calls(), logs, states])));
  const large = Array.from({ length: 4000 }, (_, i) => "  x += " + i + ";").join("\n");
  const fn = "function add(x) {\n" + large + "\n  return x;\n}";
  const plain = Array.from({ length: 4000 }, (_, i) => "// row " + i).join("\n");
  const D14 = {
    small: await request("small", "old", "TARGET", false),
    largeFunction: await request("function", fn, fn.replace("x += 3781;", "x += 2; // TARGET"), true),
    noSymbols: await request("plain", plain, plain.replace("// row 3900", "// TARGET"), true),
    longDiff: await request("long", "old", "// TARGET\n" + plain, true),
  };
  const before = calls().length;
  settings.contextWindowTokens = 4096;
  await receive({type: "ask", question: "当前范围是什么？"});
  assert.match(states.at(-1).error, /预算/);
  await receive({type: "quiz", id: states.at(-1).active.id});
  assert.match(states.at(-1).error, /预算/);
  assert.equal(calls().length, before);
  assert.deepEqual(Object.values(counts), [0, 0, 0]);
  const D13 = { ...counts, startupBrowseSaveCliCalls: 0, successfulLoginThenExecThenRejectedLogin: true,
    markersInRequestsEnvLogsHistory: 0, privacy };
  const report = { timestamp: new Date(), archive: path.basename(archive), sha256: sha(fs.readFileSync(archive)),
    host: "VSIX backend, simulated vscode, real local Git, isolated fake CLI, HTTP blocked",
    units: "Token estimates use o200k_base. Text lengths use UTF-16 except promptBytes. CLI framing excluded.",
    D02, D13, D14, smallerBudgetRejectsOldRequests: true };
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, "D02-D13-D14.json"), JSON.stringify(report, null, 2) + "\n");
  console.log("D02 8/8 · D13 pass · D14 4/4 · " + report.sha256);
}

main().catch(error => { console.error(error); process.exitCode = 1; })
  .finally(() => fs.rmSync(tmp, { recursive: true, force: true }));
