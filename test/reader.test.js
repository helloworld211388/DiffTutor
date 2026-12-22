const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const os = require("node:os");
const { capture, reopen } = require("../src/capture");
const { sourceAt, codeSize, formatSource, surrounding } = require("../src/evidence");
const { readingPlan, tokens, requestSize } = require("../src/budget");
const { investigate, mergeReads } = require("../src/reader");
const { teach } = require("../src/tutor");

const planFor = (settings = {}, home) => readingPlan({get:key=>settings[key]}, home);
const manual = { contextWindowTokens: 12000 };
const ref = (line, side = "after") => ({path:"price.ts", line, side});
const reply = (...refs) => JSON.stringify({answer:"以返回值为准。",refs});
async function fixture(t, settings = {}, extra = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "reader-")));
  t.after(() => fs.rm(root,{recursive:true, force:true}));
  const git = (...args) => execFileSync("git",["-c","core.hooksPath=/dev/null","-c","commit.gpgSign=false",
    "-c","user.email=test@example.invalid","-c","user.name=Test",...args],{cwd:root,encoding:"utf8"}).trim();
  const file = path.join(root,"price.ts");
  git("init","-q");
  const lines = ["export const price = () => distantPrice(2);",
    ...Array.from({length:2499},(_,i)=>"// unrelated row " + i)];
  lines[299] = "export function distantPrice(n) { return n * 17; }";
  await fs.writeFile(file,lines.join("\r\n"));
  for(const [name,text] of Object.entries(extra)) await fs.writeFile(path.join(root,name),text);
  git("add",".");
  git("commit","-qm","before");
  lines[0] = "export const price = () => distantPrice(3);";
  const current = lines.join("\r\n");
  await fs.writeFile(file,current);
  const plan = await planFor({...manual, ...settings});
  const snapshot = await capture({root,plan});
  return {file,root,git,plan,snapshot,current,buffers:()=>({})};
}

test("automatic, manual and service-specific window budgets include room for prompt and output", async t=>{
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),"reading-budget-"));
  t.after(()=>fs.rm(dir,{force:true,recursive:true}));
  await fs.writeFile(path.join(dir,"models_cache.json"),JSON.stringify({
    models:[{slug:"long",visibility:"list",context_window:272000}]
  }));
  const plan=await planFor({codexModel:"long"},dir);
  assert.deepEqual([plan.source,plan.mode,plan.window,plan.codeTokens,plan.files],["catalogue","smart",272000,48000,80]);
  assert(plan.characters>80000 && plan.inputTokens<plan.window);
  assert.equal((await planFor({provider:"api",codexModel:"long"},dir)).window,32768);
  assert.equal((await planFor({codexModel:"unknown"},dir)).window,32768);
  assert.equal((await planFor({codexModel:"long",contextWindowTokens:900000},dir)).window,272000);
  const limited=await planFor({...manual,readingMode:"quick"});
  assert.deepEqual([limited.codeTokens,limited.files,limited.source],[6000,40,"manual"]);
  assert.equal((await planFor({codexModel:"long",readingMode:"deep"},dir)).codeTokens,96000);
  await assert.rejects(planFor({contextWindowTokens:512}),/窗口/);
  assert.equal(tokens("hello world"),2);
  assert.equal(tokens("你好"),1);
  assert(tokens("<|endoftext|>")>0);
  assert(requestSize({prompt:"你好",schema:{type:"string"}})>tokens("你好"));
});

test("obsolete character settings neither appear in VS Code nor constrain the automatic budget", async ()=>{
  const properties = Object.assign({}, ...[require("../package.json").contributes.configuration].flat().map(g => g.properties));
  const stale = { maxInputCharacters: 80000, maxDiffCharacters: 40000 };
  for (const key of Object.keys(stale)) {
    assert(!Object.hasOwn(properties, "difftutor." + key));
  }
  for (const provider of ["api", "codex"]) {
    for (const readingMode of ["quick", "smart", "deep"]) {
      const settings = { provider, readingMode, contextWindowTokens: 272000 };
      assert.deepEqual(await planFor({...settings,...stale}), await planFor(settings));
    }
  }
});

test("citable diff rows distinguish both versions and are sent once", async t=>{
  const {snapshot:s}=await fixture(t);
  assert.match(s.diff,/-1: .*distantPrice\(2\);\n\+1: .*distantPrice\(3\);\n 2: /);
  assert.equal(codeSize(s),s.characters);
  assert(!formatSource(s.files,true).includes("distantPrice"));
  const first=sourceAt(s,"price.ts",1,"after");
  assert.match(first.snippet,/Price\(3\)/);
  assert.match(sourceAt(s,"price.ts",1,"before").snippet,/Price\(2\)/);
  assert(surrounding(first.file,first.range).text.includes("row 7"));
  assert.equal(sourceAt(s,"price.ts",2,"before"),undefined);
  await teach({action:"ask",snapshot:s,question:"变了什么",generate:({prompt,schema})=>{
    assert.deepEqual(schema.properties.refs.items.properties.side.enum,["before","after"]);
    assert.equal(prompt.match(/distantPrice\(3\)/g).length,1);
    return reply(ref(1,"before"),ref(1),ref(2));
  }});
  for(const item of [ref(2,"before"),ref(300),ref(1,"other"),ref(0),{...ref(1),path:"../price.ts"}]) {
    await assert.rejects(teach({action:"ask",snapshot:s,generate:()=>reply(item)}),/范围|格式/);
  }
});

test("smart mode follows a second hop to the test but quick mode excludes neighbors",async t=>{
  const {snapshot,root}=await fixture(t,{},{
    "cart.ts":"import { price } from './price';\nexport const cart = () => price();",
    "cart.test.ts":"import { cart } from './cart';\nexpect(cart()).toBe(51);",
    "unlikely.ts":"import { cart } from './cart';\nother(cart());",
  });
  assert.deepEqual(snapshot.coverage.related.sort(),["cart.test.ts","cart.ts"]);
  assert.deepEqual(snapshot.coverage.imports.toSorted(),[["cart.test.ts","cart.ts"],["cart.ts","price.ts"]]);
  const quick=await capture({root,plan:await planFor({...manual,readingMode:"quick"})});
  assert.deepEqual(quick.coverage.related,[]);
  assert.deepEqual(quick.coverage.imports,[]);
});

test("a follow-up recovers omitted definitions, bounds the request and saves only navigable evidence",async t=>{
  const ctx=await fixture(t);
  const {snapshot:s}=ctx;
  assert(!sourceAt(s,"price.ts",300));
  const opts={action:"ask",snapshot:s,question:"distantPrice 在第 300 行怎么计算？",
    remember(info,additions){
      assert.deepEqual(info.paths,["price.ts"]);
      assert(!info.stale && !info.planned && info.used<=ctx.plan.codeTokens);
      s.supplements=mergeReads([],additions);
      assert.deepEqual(mergeReads(s.supplements,additions),s.supplements);
    }};
  await investigate(opts,{...ctx,generate:({prompt})=>{
    assert.match(prompt,/300: export function distantPrice/);
    assert.equal(prompt.match(/distantPrice\(3\)/g).length,1);
    return reply(ref(300));
  }});
  assert.match(sourceAt(s,"price.ts",300).snippet,/n \* 17/);
  await assert.rejects(teach({...opts,generate:()=>reply(ref(300))}),/范围/);
  const quick=await planFor({...manual,readingMode:"quick"});
  await assert.rejects(investigate(opts,{...ctx,plan:quick,buffers:assert.fail,generate:()=>reply(ref(300))}),/范围/);
});

test("reading a changed worktree fails closed, historical refs keep the original blob",async t=>{
  const ctx=await fixture(t);
  const {root,git,snapshot,file,plan}=ctx;
  git("add",".");
  git("commit","-qm","after");
  const historical=await capture({root,plan,ref:git("rev-parse","HEAD")});
  assert.deepEqual(await reopen(root,snapshot,{"price.ts":"different buffer"}),[]);
  await fs.writeFile(file,"changed_checkout()");
  assert.deepEqual(await reopen(root,snapshot,{}),[]);
  assert.match((await reopen(root,historical,{}))[0].lines[299],/n \* 17/);
  let stale;
  await investigate({action:"ask",question:"distantPrice",snapshot,remember:info=>stale=info.stale},
    {...ctx,generate:({prompt})=>{
      assert.doesNotMatch(prompt,/changed_checkout|n \* 17/);
      return reply(ref(1));
    }});
  assert(stale);
  assert.deepEqual(await reopen(root,{...snapshot,format:2},{}),[]);
  assert.deepEqual(await reopen(root,{...snapshot,revision:"VIRTUAL"},{}),[]);
});

test("deep planning can choose only bounded positions and abort prevents the final request",async t=>{
  const ctx=await fixture(t,{readingMode:"deep"});
  const opts={action:"ask",question:"distantPrice 是什么",snapshot:ctx.snapshot};
  const calls=[];
  await investigate(opts,{...ctx,generate:({schema,planning,prompt})=>{
    calls.push(!!planning);
    if(planning){
      assert(schema.properties.picks);
      assert.match(prompt,/\[0,"price.ts",300,"distantPrice"/);
      return '{"picks":[0,0]}';
    }
    assert.match(prompt,/n \* 17/);
    return reply(ref(300));
  }});
  assert.deepEqual(calls,[true,false]);
  for(const bad of [{picks:[-1]},{picks:[999]},{picks:["../price.ts"]},{picks:[],path:"a"},{picks:Array(7).fill(0)}]){
    await assert.rejects(investigate(opts,{...ctx,generate:({planning})=>{
      assert(planning);return JSON.stringify(bad);
    }}),/无效位置/);
  }
  const controller=new AbortController();
  await assert.rejects(investigate({...opts,signal:controller.signal},{...ctx,generate:({planning})=>{
    assert(planning);controller.abort();return '{"picks":[]}';
  }}),{name:"AbortError"});
});

test("token-dense code is refitted and a too large full request never reaches the provider",async t=>{
  const ctx=await fixture(t);
  await fs.writeFile(ctx.file,("let x = '🐝编码🦉';\n").repeat(2800));
  const plan=await planFor({contextWindowTokens:12000});
  const snapshot=await capture({root:ctx.root,plan});
  assert(snapshot.truncated && snapshot.reading.used<=plan.codeTokens);
  assert(snapshot.characters<=plan.characters && snapshot.diff.length<=snapshot.characters);
  assert(snapshot.coverage.diffPartial.includes("price.ts"));
  await assert.rejects(investigate({action:"ask",snapshot:ctx.snapshot,question:"🐝".repeat(3100)},
    {...ctx,plan:{...ctx.plan,inputTokens:2500},generate:assert.fail}),/完整请求/);
});
