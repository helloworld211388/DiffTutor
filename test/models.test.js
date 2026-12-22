const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { cachedModels, display, chooseModel } = require("../src/models");
const { chooseReading } = require("../src/budget");

test("the reading picker writes the setting shown under DiffTutor", async () => {
  const saved = {};
  await chooseReading({
    workspace: { getConfiguration: section => ({
      get: key => saved[section + "." + key],
      update: async (key, value) => { saved[section + "." + key] = value; },
    }) },
    ConfigurationTarget: { Global: 1 },
    window: { showQuickPick: async items => items.find(item => item.id === "deep") },
  });
  assert.equal(saved["difftutor.readingMode"], "deep");
  assert.ok(Object.assign({}, ...[require("../package.json").contributes.configuration].flat().map(g => g.properties))["difftutor.readingMode"]);
});

test("upgrade copies user settings once without resurrecting resets, workspace overrides or retired keys", async () => {
  const { migrateSettings } = require("../src/settings");
  const global = {
    gitDiffExplainer: { provider: "api", codexModel: "old", showOnlyInDiffEditor: false, maxDiffCharacters: 40000 },
    difftutor: { codexModel: "user-choice" },
  };
  const state = new Map();
  const vscode = {
    ConfigurationTarget: { Global: 1 },
    workspace: { getConfiguration: section => ({
      inspect: key => ({ globalValue: global[section][key], workspaceValue: "untrusted" }),
      update: async (key, value, target) => {
        assert.equal(target, 1);
        global[section][key] = value;
      },
    }) },
  };
  const context = { globalState: { get: k => state.get(k), update: (k, v) => state.set(k, v) } };
  await migrateSettings(vscode, context);
  assert.deepEqual(global.difftutor, { codexModel: "user-choice", provider: "api", showOnlyInDiffEditor: false });
  assert.equal(global.gitDiffExplainer.codexModel, "old");
  delete global.difftutor.provider;
  await migrateSettings(vscode, context);
  assert.equal(global.difftutor.provider, undefined);
});

test("Codex model choices tolerate absent/malformed caches and exclude hidden entries", async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "diff-models-"));
  t.after(() => fs.rm(home, {recursive:true, force:true}));
  const file = path.join(home, "models_cache.json");
  assert.deepEqual(await cachedModels(home), []);
  await fs.writeFile(file, "{");
  assert.deepEqual(await cachedModels(home), []);
  await fs.writeFile(file, JSON.stringify({models:[
    {slug:"visible",visibility:"list"},{slug:"hidden",visibility:"hide"},{slug:"-flag",visibility:"list"},
  ]}));
  assert.deepEqual(await cachedModels(home), ["visible"]);
});

function setup() {
  const state = { provider:"codex", codexModel:"", model:"test-api", reasoningEffort:"low", baseUrl:"https://example.test/v1" };
  const choices = [];
  const history = new Map();
  const context = { globalState: {
    get: (key, otherwise) => history.get(key) || otherwise,
    update: async (key, value) => history.set(key, value),
  } };
  let confirm = false;
  const settings = { get: k => state[k], update: async (k,v,target) => {assert.equal(target,1);state[k]=v;} };
  const vscode = {
    workspace: { getConfiguration: () => settings },
    ConfigurationTarget: { Global: 1 },
    window: {
      showQuickPick: async items => items.find(choices.shift()),
      showWarningMessage: async (message,opts,ok) => {
        assert.match(message,/example.test/);assert.equal(opts.modal,true);return confirm ? ok : undefined;
      },
      showInputBox: async () => "demo:latest",
    },
  };
  const select = key => { choices.push(item => item.key===key); return chooseModel(vscode, context); };
  return { state, settings, history, select, store:context.globalState, run: async (approval, ...selectors) => {
    choices.push(item => item.id==="switch", ...selectors);
    confirm=approval;
    return chooseModel(vscode, context);
  }};
}

test("API selection requires confirmation and never overwrites the CLI model; switching back is independent", async () => {
  const { state, settings, history, run } = setup();
  assert.equal(display(settings).model,"CLI 默认");
  const api = item => item.id === "api", custom = item => item.id === undefined;
  await run(false, api, custom);
  assert.equal(state.provider,"codex");
  assert.equal(state.model,"test-api");
  assert.equal(history.size,0);
  await run(true,api,custom);
  assert.equal(state.provider,"api");
  assert.equal(state.model,"demo:latest");
  assert.equal(history.size,1);
  await run(false,item=>item.id==="codex",item=>item.id==="");
  assert.equal(state.provider,"codex");
  assert.equal(state.model,"demo:latest");
  assert.equal(display(settings).effort,undefined);
});

test("only three everyday settings are prominent and reading controls stay separate", () => {
  const groups = require("../package.json").contributes.configuration;
  assert(Array.isArray(groups));
  assert(groups.every((g,i)=>g.title && g.order===i+1));
  const normal = groups.flatMap(g => Object.entries(g.properties).filter(([,p])=>!p.tags?.includes("advanced")).map(([name])=>name));
  assert.deepEqual(normal,["difftutor.readingMode","difftutor.outputLanguage","difftutor.showOnlyInDiffEditor"]);
  const labels = require("../package.nls.zh-cn.json");
  assert.deepEqual(groups[0].properties[normal[0]].enumItemLabels.map(key => labels[key.slice(1,-1)]),["改动附近","自动关联","扩展阅读"]);
});

test("the model menu remembers an effort per endpoint, protocol and model, and respects a reset", async () => {
  const { modelDisplay } = require("../src/models");
  const { state,settings,store,select }=setup();
  const read = async () => (await modelDisplay(settings,store)).effort;
  Object.assign(state,{provider:"api",model:"gpt-5.4",baseUrl:"https://api.openai.com/v1/"});
  assert.equal(await read(),"跟随模型默认");
  await select("high");
  state.baseUrl="https://api.openai.com/v1/responses";
  assert.equal(await read(),"高");
  state.model="gpt-5.1";
  assert.equal(await read(),"跟随模型默认");
  state.model="gpt-5.4";
  Object.assign(state,{provider:"chat",chatBaseUrl:"https://api.openai.com/v1",chatModel:state.model});
  assert.equal(await read(),"跟随模型默认");
  state.provider="api";
  state.baseUrl="https://proxy.test/v1";
  assert.equal(await read(),undefined);
  state.baseUrl="https://api.openai.com/v1";
  assert.equal(await read(),"高");
  await select("auto");
  assert.equal(await read(),"跟随模型默认");
  assert.equal(state.reasoningEffort,"low");
});

test("Codex uses visible catalogue levels only, excludes delegation modes and rejects stale choices",async t=>{
  const { resolveEffort }=require("../src/effort");
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "dt-effort-"));
  t.after(()=>fs.rm(home,{recursive:true,force:true}));
  const service={id:"codex",executable:"codex",model:"fixture"};
  const store={get:()=>"high"};
  const read=()=>resolveEffort(service,store,home);
  assert.deepEqual((await read()).levels,[]);
  const save=levels=>fs.writeFile(path.join(home,"models_cache.json"),JSON.stringify({models:[
    {slug:"fixture",visibility:"list",supported_reasoning_levels:levels.map(effort=>({effort}))}
  ]}));
  await save(["medium","high","max","ultra","persistent","bad"]);
  assert.deepEqual((await read()).levels,["medium","high","max"]);
  assert.equal((await read()).effort,"high");
  await save(["low","medium"]);
  assert.equal((await read()).effort,undefined);
  service.model="";
  assert.deepEqual((await read()).levels,[]);
});

test("different models expose their own effort levels or token budgets", async () => {
  const { resolveEffort } = require("../src/effort");
  const { services } = require("../src/providers");
  const values = async (id,model) => (await resolveEffort({
    ...services[id], id, model, baseUrl:services[id].official,
  })).levels;
  assert.deepEqual(await values("api","gpt-5.6-sol"),["none","low","medium","high","xhigh","max"]);
  assert.deepEqual(await values("chat","gpt-5.4-mini"),["none","low","medium","high","xhigh"]);
  assert.deepEqual(await values("claude","claude-opus-4-6"),["low","medium","high","max"]);
  assert.deepEqual(await values("gemini","gemini-3.6-flash"),["minimal","low","medium","high"]);
  assert.deepEqual(await values("geminiApi","gemini-4-neon"),["low","medium","high","xhigh"]);
  assert.deepEqual(await values("geminiApi","gemini-2.5-pro"),["1024","4096","8192"]);
  for(const [id,model] of [["claude","sonnet"],["opencode","custom/gpt-5.4"],["api","gpt-5.4-not-a-model"],["gemini","auto"]])
    assert.deepEqual(await values(id,model),[]);
});

test("settings menu targets the installed extension even after a publisher change", async () => {
  const context = { extension: { id: "example.git-diff-explainer" }, globalState: { get: () => undefined } };
  for (const [id, suffix] of [["settings", ""], ["advanced", " @tag:advanced"]]) {
    const commands = [];
    await chooseModel({
      workspace: { getConfiguration: () => ({ get: () => undefined }) },
      window: { showQuickPick: async items => items.find(item => item.id === id) },
      commands: { executeCommand: (...args) => commands.push(args) },
    }, context);
    assert.deepEqual(commands, [["workbench.action.openSettings", "@ext:" + context.extension.id + suffix]]);
  }
});
