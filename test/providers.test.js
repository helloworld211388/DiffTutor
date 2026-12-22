const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { services, serviceFor, generate } = require("../src/providers");
const { resolveApiKey, manageKey } = require("../src/credentials");
const { display } = require("../src/models");
const { readingPlan } = require("../src/budget");
const properties = Object.assign({}, ...[require("../package.json").contributes.configuration].flat().map(g => g.properties));

const request = { prompt: "用中文解释 @/sample.ts\n$(false)", schema: {
  type: "object", properties: { answer: { type: "string" } }, required: ["answer"], additionalProperties: false,
} };
const settings = values => ({ get: k => values[k] ?? properties["difftutor." + k]?.default });
const answer = JSON.stringify({ answer: "结果" });

test("all providers have application-only settings, distinct models and no cross-provider fallback", async () => {
  const ids = Object.keys(services);
  assert.deepEqual(properties["difftutor.provider"].enum, ids);
  assert.equal(new Set(Object.values(services).map(v => v.field)).size, ids.length);
  for (const [id, svc] of Object.entries(services)) {
    const v = settings({ provider: id, codexModel: "codex-only" });
    for (const key of [svc.field, svc.address || id + "Path"]) assert.equal(properties["difftutor." + key].scope, "application");
    assert.equal(display(v).provider, svc.label);
    assert.equal(display(v).effort, undefined);
    if (id !== "codex") assert.notEqual(display(v).model, "codex-only");
  }
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "dt-catalog-"));
  try {
    await fs.writeFile(path.join(home, "models_cache.json"), JSON.stringify({models:[
      {slug:"codex-only",visibility:"list",context_window:200000},
    ]}));
    assert.equal((await readingPlan(settings({provider:"gemini",codexModel:"codex-only"}),home)).source,"estimate");
  } finally { await fs.rm(home,{recursive:true,force:true}); }
  for (const v of [{provider:"missing"},{provider:"constructor"},{provider:"opencode",opencodeModel:"wrong"},
      {provider:"claude",claudeModel:"--danger"},{provider:"chat",chatModel:"model",chatBaseUrl:"https://example.com?key=oops"}]) {
    await assert.rejects(generate(request, assert.fail, settings(v)), /服务|模型|地址/);
  }
});

async function mock(t, response) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req.setEncoding("utf8")) text += chunk;
    calls.push({ url:req.url, headers:req.headers, body:JSON.parse(text) });
    res.end(JSON.stringify(response));
  });
  await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  return { url:"http://127.0.0.1:" + server.address().port + "/v1", calls };
}

for (const [id, pathEnd, auth, response, incomplete] of [
  ["anthropic", "/messages", "x-api-key", { content:[{type:"text", text:answer}],stop_reason:"end_turn" }, {stop_reason:"max_tokens"}],
  ["geminiApi", "/models/demo:generateContent", "x-goog-api-key",
    {candidates:[{finishReason:"STOP",content:{parts:[{thought:true,text:"omit"},{text:answer}]}}]}, {candidates:[{finishReason:"SAFETY"}]}],
  ["chat","/chat/completions","authorization",{choices:[{finish_reason:"stop",message:{content:"```json\n"+answer+"\n```"}}]}, {choices:[{finish_reason:"length",message:{content:answer}}]}],
]) test(id + " speaks its native HTTP format, without leaking keys or returning incomplete data", async t => {
  const {url,calls} = await mock(t,response);
  const svc = services[id];
  const invoke = () => generate(request, async s => {
    assert.equal(s.id,id);
    assert.equal(s.baseUrl,url);
    return "TEST_ONLY";
  }, settings({ provider:id,[svc.address]:url+"/",[svc.field]:"demo" }));
  assert.equal(await invoke(),answer);
  const [{headers,body,url:route}] = calls;
  assert.equal(route,"/v1"+pathEnd);
  assert.equal(headers[auth],auth==="authorization"?"Bearer TEST_ONLY":"TEST_ONLY");
  assert.doesNotMatch(JSON.stringify(body),/TEST_ONLY|reasoning_effort/);
  if (id==="geminiApi") {
    assert.equal(body.contents[0].parts[0].text,request.prompt);
    assert.deepEqual(body.generationConfig.responseJsonSchema,request.schema);
  } else if (id==="anthropic") {
    assert.equal(body.messages[0].content,request.prompt);
    assert.deepEqual(body.output_config.format.schema,request.schema);
    assert.ok(headers["anthropic-version"]);
  } else {
    assert.ok(body.messages.some(m=>m.content.includes(JSON.stringify(request.schema))));
    assert.ok(body.messages.some(m=>m.content.includes(request.prompt)));
  }
  Object.assign(response,incomplete);
  await assert.rejects(invoke(), /完整/);
  assert.equal(calls.length,2);
});

test("SecretStorage is scoped by service and endpoint, and custom gateways never inherit official keys", async () => {
  const secrets = new Map();
  const context = {secrets:{get:k=>secrets.get(k),store:(k,v)=>secrets.set(k,v),delete:k=>secrets.delete(k)}};
  const values = {provider:"anthropic",anthropicBaseUrl:"https://proxy.test/a"};
  let input = "key-one";
  const vscode = { workspace:{getConfiguration:()=>settings(values)}, window:{
    showInputBox:async opts=>{ assert.equal(opts.password,true); return input; }, showInformationMessage:()=>{},
  }};
  const get = () => resolveApiKey(vscode,context,serviceFor(settings(values)),{ANTHROPIC_API_KEY:"official"});
  await manageKey(vscode,context,"set");
  input = undefined;
  assert.equal(await get(),"key-one");
  values.anthropicBaseUrl = "https://proxy.test/b";
  assert.equal(await get(),undefined);
  values.provider = "chat";
  values.chatBaseUrl = "https://proxy.test/a";
  assert.equal(await get(),undefined);
  values.provider = "anthropic";
  delete values.anthropicBaseUrl;
  assert.equal(await get(),"official");
  values.anthropicBaseUrl = "https://proxy.test/a";
  await manageKey(vscode,context,"clear");
  assert.equal(await get(),undefined);
});

test("an old Responses key cannot silently follow a changed host", async () => {
  const secrets = new Map([["gitDiffExplainer.apiKey","old"]]);
  const context = {secrets:{get:k=>secrets.get(k),store:(k,v)=>secrets.set(k,v),delete:k=>secrets.delete(k)}};
  let accept = false;
  const vscode = {window:{showWarningMessage:async (m,o,yes)=>accept?yes:undefined,showInputBox:async()=>undefined}};
  const get = host => resolveApiKey(vscode,context,serviceFor(settings({provider:"api",baseUrl:host})),{});
  assert.equal(await get("https://proxy.test"),undefined);
  accept = true;
  assert.equal(await get("https://proxy.test"),"old");
  assert.equal(await get("https://another.test"),undefined);
  assert.equal(await get("https://proxy.test"),"old");
});

for (const [id,result] of [
  ["claude",{type:"result",subtype:"success",structured_output:JSON.parse(answer)}],
  ["gemini",{response:answer}],
  ["opencode",{type:"text",part:{text:answer}}],
]) test(id+" CLI uses stdin, a temporary workspace and no API keys", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "dt-cli-"));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const exe=path.join(dir,"fixture.js"),log=path.join(dir,"calls");
  await fs.writeFile(exe,`#!/usr/bin/env node
const fs=require("node:fs"),args=process.argv.slice(2);
if(args.includes("--help")){console.log("opencode run --format json --standalone --variant");process.exit(0)}
const stdin=fs.readFileSync(0,"utf8");
const config=fs.existsSync("opencode.json")?JSON.parse(fs.readFileSync("opencode.json")):null;
const policy=args.includes("--policy")?fs.readFileSync(args[args.indexOf("--policy")+1],"utf8"):null;
const gemini=fs.existsSync(".gemini/settings.json")?JSON.parse(fs.readFileSync(".gemini/settings.json")):null;
fs.writeFileSync(${JSON.stringify(log)},JSON.stringify({args,stdin,config,policy,gemini,cwd:process.cwd(),env:Object.keys(process.env)}));
if(stdin.includes("diagnostic"))console.log("PRIVATE_CLI_DATA");
else console.log(${JSON.stringify(JSON.stringify(result))});
`,{mode:0o700});
  const model=id==="opencode"?"vendor/model":"example";
  const s=settings({provider:id,[id+"Path"]:exe,[id+"Model"]:model});
  assert.equal(await generate(request,assert.fail,s),answer);
  const call=JSON.parse(await fs.readFile(log,"utf8"));
  assert.ok(call.args.includes(model));
  assert.ok(!call.args.join(" ").includes("sample.ts"));
  assert.match(call.stdin,/sample\.ts/);
  assert.ok(!call.env.some(k=>/KEY|SECRET|_TOKEN/.test(k)));
  assert.notEqual(call.cwd,process.cwd());
  await assert.rejects(fs.stat(call.cwd),{code:"ENOENT"});
  if(id==="claude"){
    assert.ok(call.args.includes("--no-session-persistence"));
    assert.equal(call.args[call.args.indexOf("--tools")+1],"");
    assert.deepEqual(JSON.parse(call.args[call.args.indexOf("--json-schema")+1]),request.schema);
  } else {
    assert.ok(call.stdin.includes(JSON.stringify(request.schema)));
    if(id==="gemini") {
      assert.match(call.policy,/deny/);
      assert.doesNotMatch(call.stdin,/(?<!\\)@/);
    } else {
      assert.ok(call.args.includes("--standalone"));
      assert.equal(call.config.permissions[0].effect,"deny");
    }
  }
  assert(!call.args.includes("--effort") && !call.args.includes("--variant") && !call.gemini?.modelConfigs);
  const known={claude:"claude-sonnet-4-6",gemini:"gemini-3-flash-preview",opencode:"openai/gpt-5.4"}[id];
  await generate(request,assert.fail,settings({provider:id,[id+"Path"]:exe,[id+"Model"]:known}),{get:()=>"high"});
  const next=JSON.parse(await fs.readFile(log,"utf8"));
  if (id==="gemini") {
    const [override]=next.gemini.modelConfigs.customOverrides;
    assert.equal(override.match.model,known);
    assert.deepEqual(override.modelConfig.generateContentConfig.thinkingConfig,{thinkingLevel:"HIGH"});
  } else assert.equal(next.args[next.args.indexOf(id==="claude"?"--effort":"--variant")+1],"high");
  await assert.rejects(generate({...request,prompt:"diagnostic"},assert.fail,s),e=>!/PRIVATE/.test(e.message)&&/返回/.test(e.message));
});

test("an OpenCode alias that identifies as Codewiz never receives the prompt", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),"dt-alias-"));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const exe=path.join(dir,"alias.js"), log=path.join(dir,"calls");
  await fs.writeFile(exe,`#!/usr/bin/env node
    const fs = require("node:fs");
    fs.appendFileSync(${JSON.stringify(log)},JSON.stringify([process.argv.slice(2), fs.readFileSync(0,"utf8")]));
    console.log("codewiz run --format json");
  `,{mode:0o700});
  await assert.rejects(generate(request,assert.fail,settings({provider:"opencode",opencodePath:exe})),/Codewiz.*未发送源码/);
  assert.deepEqual(JSON.parse(await fs.readFile(log,"utf8")),[["run","--help"],""]);
});

test("the picker remembers the OpenCode gateway only after confirmation, distinct from CLI and official endpoints", async () => {
  const { chooseModel } = require("../src/models");
  const state={provider:"gemini",geminiModel:"previous",chatModel:"previous-model"};
  const prefs={...settings(state),update:(k,v)=>{state[k]=v}};
  const context={globalState:{get:()=>[],update:()=>{}}};
  let accept=false;
  const vscode={
    workspace:{getConfiguration:()=>prefs},ConfigurationTarget:{Global:1},
    window:{
      showInputBox:async()=>"example-model",
      showWarningMessage:async(m,o,yes)=>{assert.match(m,/opencode.ai\/inference\/openai\/v1/);return accept?yes:undefined},
    },
  };
  for(const accepted of [false,true]){
    const next=["switch","chat","@opencode",undefined];
    vscode.window.showQuickPick=async items=>{
      const id=next.shift();
      const item=items.find(i=>i.id===id);
      assert.ok(item);
      return item;
    };
    accept=accepted;
    await chooseModel(vscode,context);
    assert.equal(state.geminiModel,"previous");
    assert.equal(state.provider,accepted?"chat":"gemini");
    assert.equal(state.chatBaseUrl,accepted?"https://opencode.ai/inference/openai/v1":undefined);
    assert.equal(state.chatModel,accepted?"example-model":"previous-model");
  }
});

test("official APIs use native effort fields only for a known model and a supported choice",async t=>{
  let payload;
  t.mock.method(global,"fetch",async (_,options)=>{
    payload=JSON.parse(options.body);
    return {ok:true,json:async()=>({output_text:answer,content:[{type:"text",text:answer}],stop_reason:"end_turn",
      candidates:[{finishReason:"STOP",content:{parts:[{text:answer}]}}],choices:[{finish_reason:"stop",message:{content:answer}}]})};
  });
  async function call(id,model,value,url=services[id].official) {
    const s=settings({provider:id,[services[id].field]:model,[services[id].address]:url,reasoningEffort:"high"});
    assert.equal(await generate(request,async()=>"fixture",s,{get:()=>value}),answer);
    return payload;
  }
  assert.deepEqual((await call("api","gpt-5.4","xhigh")).reasoning,{effort:"xhigh"});
  assert.equal((await call("chat","gpt-5.4","high")).reasoning_effort,"high");
  assert.equal((await call("anthropic","claude-opus-4-6","max")).output_config.effort,"max");
  assert.deepEqual(payload.output_config.format.schema,request.schema);
  assert.deepEqual((await call("geminiApi","gemini-3.1-pro-preview","medium")).generationConfig.thinkingConfig,{thinkingLevel:"MEDIUM"});
  assert.deepEqual((await call("geminiApi","gemini-2.5-flash","1024")).generationConfig.thinkingConfig,{thinkingBudget:1024});
  for (const item of [["api","gpt-5.4","auto"],["api","gpt-5.4",undefined],["api","gpt-5.4","low","https://other.test/v1"],
    ["api","gpt-5.4-unknown","high"],["chat","gpt-6.3-astra","max"],["chat","gpt-4o","low"],
    ["anthropic","claude-sonnet-4-6","xhigh"],["geminiApi","gemini-3-pro-preview","medium"],["geminiApi","gemini-2.5-pro","0"]])
    assert.doesNotMatch(JSON.stringify(await call(...item)),/reasoning|effort|thinkingConfig/);
});
