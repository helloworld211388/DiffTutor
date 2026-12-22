const path=require("node:path");
const fs=require("node:fs");
const assert=require("node:assert/strict");
const {execFileSync}=require("node:child_process");
const {createHash}=require("node:crypto");
const en=require("../locales/en.json");
const {install,launch,wait,poll,vsix}=require("./vscode");
const {actions,logs,records}=require("./actions");
const [base,out]=process.argv.slice(2);
const root=path.join(base,"订单示例");
const file=name=>path.join(root,name);
const flag=mode=>fs.writeFileSync(path.join(base,"mode"),mode);
const cli=path.join(base,"fake");
const prepare=()=>fs.writeFileSync(cli,"#!"+process.execPath+"\n"+fs.readFileSync("scripts/mock-cli.js"),{mode:0o700});
const git=(...args)=>execFileSync("git",["--no-optional-locks","-c","core.hooksPath=/dev/null","-c","user.name=Test","-c","user.email=test@example.test",...args],{cwd:root,encoding:"utf8"});
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
const proof={vsix:sha(fs.readFileSync(vsix)),targets:[],failures:[],recoveries:[],attempts:[]};
const feature = {
  1:["value * 1",3], 2:["value + 2",5,"配送费"], 3:["value * 3",9,"单价"], 4:["Math.max(value, 5)",5,"最低消费"],
};
function change(n) {
  fs.writeFileSync(file("calc.js"),`export function total(value) {\n  return ${feature[n][0]};\n}\n`);
  fs.writeFileSync(file("check.js"),`import {total} from './calc.js'\nconsole.assert(total(3) === ${feature[n][1]})\n`);
}
function fingerprint(){
  return [git("status","--porcelain","-uall"),git("ls-files","--stage"),
    ...fs.readdirSync(root).filter(f=>f!==".git").map(f=>f+sha(fs.readFileSync(file(f))))];
}
function save(){
  fs.writeFileSync(path.join(out,"desktop.json"),JSON.stringify(proof,null,2));
}
function calls(){
  return fs.readFileSync(path.join(base,"inputs.jsonl"),"utf8").trim().split("\n").map(s=>JSON.parse(s));
}
let win, a, frame;
async function open(theme,width) {
  win=await launch(base,"desktop",root,{"difftutor.codexPath":cli,
    "difftutor.timeoutSeconds":5,"workbench.colorTheme":theme},width,950);
  frame=await win.board();
  a=actions(win,frame,out);
}
async function stop(){
  if(!win) return;
  proof.failures.push(...win.failures);
  await win.stop();
  fs.writeFileSync(path.join(out,"desktop.log"),logs(win.profile));
  win=null;
}
async function main(){
  fs.mkdirSync(out,{recursive:true});
  fs.mkdirSync(root,{recursive:true});
  install(base);prepare();flag("ok");
  git("init","-q");
  fs.writeFileSync(file("entry.js"),"import {total} from './calc.js'\nexport const order = count => total(count)\n");
  for(const n of [1,2]){
    change(n);git("add",".");git("commit","-qm","Version "+n);
  }
  change(3);
  const before=fingerprint();
  await open("Default Light Modern",1550);
  await a.shot("01-welcome");
  const threads=[];
  for(const [i,n] of [3,2,4].entries()){
    console.log("thread",n);
    if(n===4)change(4);
    await a.lesson(n===2,i);
    assert.match(await a.test("lesson-title").innerText(),new RegExp(feature[n][2]));
    if(n===3)await a.shot("02-lesson");
    const prompt=calls().at(-1);
    if(n===2)assert(!prompt.includes("value * 3") && prompt.includes("value + 2"));
    if(n===3)assert(!prompt.includes("value * 1;") && prompt.includes("value * 3"));
    for(const link of await a.test("source").all()){
      const target=await a.source(link);
      assert.equal(target.scheme,n===2?"diff-learning":"file");
      const text=(n===2?git("show","HEAD:"+target.path):fs.readFileSync(file(target.path),"utf8")).split("\n")[target.line-1];
      assert(text.includes(target.path==="entry.js"?"total(count)":target.path==="calc.js"?feature[n][0]:"total(3)"));
      proof.targets.push({n,feature:feature[n][2],text,...target});
    }
    if(n!==4)await a.shot("03-source-"+n);
    const q="订单 "+n+" 的输入值改为 3 ，总额是多少？";
    await a.ask(q,0);
    await a.ask("那换成相同的数量再提交一次呢？",1);
    if(n!==4)await a.shot("04-ask-"+n);
    const id=await a.test("message").first().getAttribute("data-id");
    await a.practice(id);
    const text=(await frame.locator("body").innerText())+await frame.locator("body").ariaSnapshot();
    assert(!text.includes(en.correct.split("{")[0]));
    assert(!/正确答案|漏掉了|验证时可以|正确，返回/.test(text));
    await a.submit(1,true);
    const [r]=records(win.profile);
    assert.deepEqual(r.quizzes[0].attempts,[1]);
    proof.attempts.push(r.quizzes[0].attempts);
    threads.push({id,record:r.id,n});
    await a.closeHistory();save();
  }
  change(3);
  assert.deepEqual(fingerprint(),before);
  const saved=records(win.profile);
  assert.equal(saved.length,3);
  assert.equal(saved.flatMap(r=>r.messages).length,6);
  await stop();
  flag("logout");
  await open("Default Dark Modern",1000);
  assert.deepEqual(records(win.profile),saved);
  await a.openHistory();
  await a.shot("05-restart");
  for (const [j,r] of saved.entries()){
    await a.openHistory();
    await a.test("history-item").nth(j).click();
    await a.click("tab-ask");
    await a.test("answer-text").nth(1).waitFor();
    for(const [i,m] of r.messages.entries())assert((await a.test("message").nth(i).innerText()).includes(m.question));
    await a.click("tab-quiz");
    assert((await a.test("feedback").innerText()).includes(en.right));
    await a.click("tab-lesson");
  }
  assert.equal(calls().length,12);
  proof.restored={lessons:3,questions:6,attempts:3,modelCalls:0};
  flag("ok");
  for(const {id,n} of threads.slice(0,2)){
    await a.practice(id);
    await a.submit(0);
    assert.match(await a.test("feedback").innerText(),/漏掉了/);
    await a.shot("06-feedback-"+n);
    await a.source(a.test("feedback").getByTestId("source").first());
    await a.click("retry-quiz");
    assert((await a.submit(1)).includes(en.right));
    const q=records(win.profile).find(r=>r.messages[0].id===id).quizzes.at(-1);
    assert.deepEqual(q.attempts,[0,1]);
    proof.attempts.push(q.attempts);
    await a.shot("07-retry-"+n);
  }
  await a.practice(threads[0].id);
  await a.click("reveal");
  assert((await a.test("feedback").innerText()).includes(en.unscored));
  await a.click("tab-lesson");
  const old=fs.readFileSync(file("calc.js"));
  for(const updated of ["\n".repeat(30)+old,"export function total(value) {\n return 0;\n}",null]){
    if(updated)fs.writeFileSync(file("calc.js"),updated); else fs.unlinkSync(file("calc.js"));
    await wait(600);
    const target=await a.source(a.test("source").nth(1));
    assert.equal(target.scheme,"diff-learning");
    proof.targets.push({stale:true,...target});
  }
  fs.writeFileSync(file("calc.js"),old);
  await a.shot("08-stale");
  await a.click("tab-ask");
  for(const mode of ["missing","logout","quota","wait","invalid","cancel"]){
    console.log("recovery",mode);
    if(mode==="missing")fs.unlinkSync(cli);
    flag(mode==="cancel"?"wait":mode);
    const question="测试恢复 "+mode;
    await a.test("ask-input").waitFor();
    const count=await a.test("message").count();
    await a.test("ask-input").fill(question);
    await a.test("ask-input").press("Enter");
    if(mode==="cancel"){
      await a.test("cancel").waitFor();
      assert.equal(await a.test("ask-input").inputValue(),"");
      assert((await a.test("pending-question").innerText()).includes(question));
      assert.equal(await a.test("message").count(),count);
      await a.test("elapsed").filter({hasText:/[1-9]/}).waitFor();
      await a.shot("pending");
      await a.click("cancel");
      await a.test("cancel").waitFor({state:"hidden"});
    }else await a.test("error").waitFor({timeout:15000});
    assert.equal(await a.test("ask-input").inputValue(),question);
    assert.equal(await a.test("message").count(),count);
    const reason=mode==="cancel"?"cancel":await a.test("error").innerText();
    if(mode==="missing")prepare();
    flag("ok");
    if(mode==="cancel")await a.test("ask-input").press("Enter");else await a.click("retry");
    await a.test("error").waitFor({state:"hidden"});
    await a.test("message").nth(count).waitFor();
    proof.recoveries.push({mode,reason,restored:true});save();
  }
  flag("wait");
  await a.test("ask-input").fill("等回答时能写下一个问题吗？");
  await a.click("ask-send");
  await a.test("pending-question").waitFor();
  await a.test("ask-input").fill("下一条草稿");
  await a.click("cancel");
  await a.test("pending-question").waitFor({state:"hidden"});
  assert.equal(await a.test("ask-input").inputValue(),"下一条草稿");
  flag("slow");
  const count=await a.test("message").count();
  await a.click("ask-send");
  await a.test("pending-question").waitFor();
  await a.test("ask-input").fill("再问一个");
  const area=frame.locator("main.scroll");
  await area.evaluate(n=>{n.scrollTop=0});
  await a.test("message").nth(count).waitFor();
  assert.equal(await area.evaluate(n=>n.scrollTop),0);
  assert.equal(await a.test("ask-input").inputValue(),"再问一个");
  proof.pending={cancelledDraft:true,nextDraft:true,scrollPreserved:true};
  flag("badref");await a.click("workspace");
  await a.test("error").waitFor();
  assert((await a.test("error").innerText()).includes(en.invalidRef));
  await a.click("dismiss");
  const keep=records(win.profile).filter(r=>r.id!==threads[0].record);
  await a.click("delete");await a.click("confirm-delete");
  await poll(()=>records(win.profile).length===2);
  await stop();
  await open("Default High Contrast",1480);
  await a.shot("09-contrast");
  assert.equal(await a.test("history-item").count(),2);
  assert.deepEqual(records(win.profile),keep);
  assert.deepEqual(fingerprint(),before);
  proof.repositoryUnchanged=true;
  proof.done=true;
}
main().catch(async e=>{
  console.error(e);process.exitCode=1;
  if(win)await win.page.screenshot({path:path.join(out,"failure.png")}).catch(()=>{});
}).finally(async()=>{await stop();save()});
