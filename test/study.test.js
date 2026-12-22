const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { Study, Library, sourceAt } = require("../src/study");
const { teach } = require("../src/tutor");

const ref = { path: "src/cart.ts", side:"after", line: 18 };
const refs = [ref];

function snapshot(tag) {
  return {
    label: "购物车", revision: tag, truncated: false,
    stats: { files: 1, additions: 1, deletions: 1 },
    diff: "@@ -18 +18 @@\n-return 0;\n+return count * 2; // patch-" + tag,
    files: [{ path: ref.path, side: "after", ranges: [
      { start: 18, text: "return count * 2; // code-" + tag },
    ] }],
  };
}

function response(action, tag, number) {
  if (action === "lesson") return {
    title: "lesson-" + tag, summary: "每件两元", concept: "乘法", why: "单价乘数量",
    takeaways: ["检查单价"], tour: [{ ...ref, startLine:18, endLine:18, role:"core", syntax:{term:"乘法运算",meaning:"将件数乘以二。"}, title: "计算金额", body: "乘以二" }],
  };
  if (action === "ask") return { answer: "answer-" + tag + "-" + number, refs };
  const count = number + 1;
  const correct = [1, 0, 2, 1][number % 4];
  const options = [count, 3 * count];
  options.splice(correct, 0, 2 * count);
  return {
    stem: "每件 2 元，买 " + count + " 件需要多少钱？",
    options: options.map(String), correct, explanation: "explanation-" + tag + "-" + number,
    feedback: options.map(n => "feedback-" + tag + "-" + n), refs,
  };
}

async function makeStorage(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "diff-tutor-history-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

// Run the real Study -> teach -> response validation -> disk write -> publish
// path. Only snapshot collection and the external model are deterministic.
async function open(storage, root = "repo", model) {
  const calls = [], events = [];
  const library = new Library(storage, path.join(storage, root));
  assert.equal(await library.load(), 0);
  const study = new Study(library, {
    prepare: async ({ ref }) => snapshot(ref),
    publish: state => events.push(structuredClone(state)),
    generate: opts => teach({
      ...opts,
      generate: async ({ prompt, signal }) => {
        const { action, snapshot: { revision } } = opts;
        const number = calls.filter(c => c.action === action && c.revision === revision).length;
        calls.push({ action, prompt, signal, revision });
        if (model) await model(opts);
        return JSON.stringify(response(action, revision, number));
      },
    }),
  });
  return { library, study, calls, events };
}

test("a question is visible while waiting, but cancellation never saves it or a late answer", async t => {
  const storage = await makeStorage(t);
  let release, started;
  const waiting = new Promise(resolve => { started = resolve; });
  const { study, events } = await open(storage, "repo", async opts => {
    if (opts.action !== "ask") return;
    opts.progress("正在核对源码");
    started();
    await new Promise(resolve => { release = resolve; });
  });
  await study.run("lesson", { ref: "WORKTREE" });
  const before = Date.now();
  const run = study.run("ask", { question: "  这个价格是多少？ " });
  const sent = events.at(-1);
  await waiting;
  assert.equal(sent.asking?.question, "这个价格是多少？");
  assert.ok(sent.asking.startedAt >= before && sent.asking.startedAt <= Date.now());
  assert.deepEqual(study.state().asking, sent.asking);
  assert.equal(study.state().progress, "正在核对源码");
  assert.equal(study.state().items[0].questions.length, 0);
  assert.equal(study.state().active.messages.length, 0);
  study.reset();
  assert.equal(study.state().asking, undefined);
  release();
  await run;
  assert.deepEqual((await open(storage)).study.active.messages, []);
});

test("a completed answer stays in its thread without pulling a reader off another tab", async t => {
  const { study } = await open(await makeStorage(t));
  await study.run("lesson", { ref: "WORKTREE" });
  const run = study.run("ask", { question: "单价多少？" });
  study.select(study.id, "lesson");
  await run;
  assert.equal(study.state().tab, "lesson");
  assert.equal(study.state().targetId, "");
  assert.equal(study.state().asking, undefined);
  assert.equal(study.active.messages[0].question, "单价多少？");
});

test("workspace shows which changes are being read, then how many files are being explained", async t => {
  const { study, events } = await open(await makeStorage(t));
  const run = study.run("lesson", { ref: "WORKTREE" });
  assert.match(events.at(-1).progress || "", /未提交/);
  await run;
  assert.ok(events.some(e => /1 个文件/.test(e.progress)));
  assert.equal(study.state().busy, null);
  assert.equal(study.state().progress, undefined);
});

test("D05 two interleaved threads carry the right sources, prior question and answer on all four calls", async t => {
  const { study, calls } = await open(await makeStorage(t));
  const ids = {};
  for (const tag of ["ALPHA", "BETA"]) {
    await study.run("lesson", { ref: tag });
    ids[tag] = study.id;
  }
  for (let turn = 0; turn < 2; turn++) {
    for (const tag of ["ALPHA", "BETA"]) {
      study.select(ids[tag], "ask");
      const first = "这个价格是多少？question-" + tag;
      const question = turn === 0 ? first : "那改成 3 件呢？";
      await study.run("ask", { question });
      const { prompt } = calls.at(-1);
      for (const text of ["code-" + tag, "patch-" + tag, "lesson-" + tag, question, first]) {
        assert.ok(prompt.includes(text), text);
      }
      assert.equal(prompt.includes("answer-" + tag + "-0"), turn > 0);
      assert.ok(!prompt.includes(tag === "ALPHA" ? "BETA" : "ALPHA"));
      assert.equal(study.active.messages.length, turn + 1);
      assert.equal(study.active.messages.at(-1).question, question);
    }
  }
  assert.equal(calls.filter(c => c.action === "ask").length, 4);
});

test("D06 five out-of-order completions preserve B, deduplicate clicks and suppress stale A", async t => {
  let started, release;
  const { study, library, calls, events } = await open(await makeStorage(t), "repo", async opts => {
    if (opts.snapshot.revision.startsWith("SLOW")) {
      started();
      await new Promise(resolve => { release = resolve; });
    }
  });
  for (let i = 0; i < 5; i++) {
    const pending = new Promise(resolve => { started = resolve; });
    const slow = study.run("lesson", { ref: "SLOW-" + i });
    await pending;
    const fast = { ref: "FAST-" + i };
    await Promise.all([study.run("lesson", fast), study.run("lesson", fast)]);
    const current = study.id;
    assert.equal(study.active.snapshot.revision, fast.ref);
    assert.equal(calls.at(-2).signal.aborted, true);
    release();
    await slow;
    assert.equal(study.id, current);
    assert.equal(study.state().busy, null);
    assert.equal(study.state().error, "");
    assert.equal(events.at(-1).active.revision, fast.ref);
    assert.equal(library.ordered.length, i + 1);
    assert.equal(calls.length, 2 * (i + 1));
  }
  assert.ok(!events.some(e => e.active?.revision.startsWith("SLOW")));
});

async function learn(study, tag) {
  await study.run("lesson", { ref: tag });
  await study.run("ask", { question: "question-" + tag });
  const sourceId = study.active.messages[0].id;
  await study.run("quiz", { sourceId });
  assert.equal(study.active.quizzes[0].sourceId, sourceId);
  return study.active;
}

test("D09 repositories with identical names and paths stay separate; deleting a lesson removes all related data", async t => {
  const storage = await makeStorage(t);
  const left = await open(storage, "left/app");
  const right = await open(storage, "right/app");
  const keep = await learn(left.study, "KEEP");
  const remove = await learn(left.study, "REMOVE");
  const other = await learn(right.study, "OTHER");
  assert.notEqual(left.library.dir, right.library.dir);
  assert.equal(remove.snapshot.files[0].path, other.snapshot.files[0].path);
  assert.equal(remove.snapshot.label, other.snapshot.label);
  assert.ok(left.calls.every(c => !c.prompt.includes("OTHER")));
  assert.ok(right.calls.every(c => !/KEEP|REMOVE/.test(c.prompt)));
  assert.ok(!JSON.stringify(left.study.state()).includes("OTHER"));
  assert.ok(!/KEEP|REMOVE/.test(JSON.stringify(right.study.state())));
  await left.study.remove(other.id);
  await left.study.remove(remove.id);
  assert.equal(left.study.id, keep.id);
  assert.ok(!JSON.stringify(left.study.state()).includes("REMOVE"));
  assert.deepEqual(await fs.readdir(left.library.dir), [keep.id + ".json"]);
  for (const [root, record] of [["left/app", keep], ["right/app", other]]) {
    const reopened = await open(storage, root);
    assert.deepEqual(reopened.library.ordered, [record]);
    assert.equal(reopened.calls.length, 0);
  }
});

test("D10 four exercises hide keys before answering, preserve feedback, retry, reveal and deduplicate submissions", async t => {
  const storage = await makeStorage(t);
  const { study, calls, events } = await open(storage);
  await learn(study, "GRADE");
  for (let n = 1; n < 4; n++) await study.run("quiz", { sourceId: study.active.messages[0].id });
  const pending = study.state().active.quizzes;
  assert.equal(pending.length, 4);
  for (const quiz of pending) {
    for (const key of ["correct", "explanation", "feedback", "refs"]) assert.ok(!(key in quiz));
    assert.deepEqual(quiz.attempts, []);
    assert.equal(quiz.revealed, false);
  }
  assert.doesNotMatch(JSON.stringify(events), /feedback-GRADE|explanation-GRADE|"correct"/);
  const answer = (n, index, attempt = 0) => study.grade({ type: "answer", quizId: pending[n].id, index, attempt });
  const quiz = n => study.state().active.quizzes[n];
  await answer(0, 1);
  assert.equal(quiz(0).correct, 1);
  assert.deepEqual(quiz(0).attempts, [1]);
  await answer(1, 1);
  assert.equal(quiz(1).correct, 0);
  assert.equal(quiz(1).feedback[1], "feedback-GRADE-2");
  const [location] = quiz(1).refs;
  assert.equal(sourceAt(study.active.snapshot, location.path, location.line).snippet, "return count * 2; // code-GRADE");
  await answer(1, 0, 1);
  assert.deepEqual(quiz(1).attempts, [1, 0]);
  await study.grade({ type: "reveal", quizId: pending[2].id });
  assert.equal(quiz(2).correct, 2);
  assert.equal(quiz(2).revealed, true);
  assert.deepEqual(quiz(2).attempts, []);
  assert.deepEqual(quiz(3), pending[3]);
  await Promise.all([answer(3, 2), answer(3, 2)]);
  assert.deepEqual(quiz(3).attempts, [2]);
  assert.equal(quiz(3).correct, 1);
  assert.equal(calls.length, 6);
  const reopened = await open(storage);
  assert.deepEqual(reopened.study.active.quizzes, study.active.quizzes);
  assert.equal(reopened.calls.length, 0);
});

test("practice avoids later examples and prior stems without using subsequent answers", async t => {
  const { study, calls } = await open(await makeStorage(t));
  const first = await learn(study, "TOPIC");
  await study.run("ask", { question: "换成没有网络的设备呢？" });
  await study.run("quiz", {sourceId: first.messages[0].id});
  const context = JSON.parse(calls.at(-1).prompt.split("当前讲解与问题 ").at(-1));
  assert.equal(context.sourceQuestion, first.messages[0].question);
  assert.deepEqual(context.otherQuestions, ["换成没有网络的设备呢？"]);
  assert.deepEqual(context.previousExercises, [first.quizzes[0].stem]);
  assert.doesNotMatch(JSON.stringify(context), /answer-TOPIC-1|feedback-TOPIC/);
  study.generate = async () => ({...first.quizzes[0], stem:" "+ first.quizzes[0].stem});
  await study.run("quiz",{sourceId: first.messages[0].id});
  assert.match(study.error, /重复/);
  assert.equal(study.active.quizzes.length,2);
});

test("local-only rename lessons show coverage and cannot send any generated requests", async t => {
  const { study, calls } = await open(await makeStorage(t));
  const coverage = { total: 1, full: [], partial: [], omitted: [], skipped: 0,
    renames: [{ path: "b", oldPath: "a", unchanged: true }] };
  study.prepare = async () => ({ coverage, revision: "INDEX", files: [],
    localLesson: { title: "改名", summary: "a → b", concept: "重命名", why: "未改动", tour: [], takeaways: [] } });
  await study.run("lesson");
  assert.equal(study.state().active.localOnly, true);
  assert.deepEqual(study.state().active.coverage, coverage);
  study.select(study.id, "quiz");
  assert.equal(study.tab, "lesson");
  await study.run("ask", {question:"?"});
  await study.run("quiz");
  assert.equal(calls.length, 0);
  assert.equal(study.state().learning.topics.length, 0);
});

test("cross-repo browsing is opt-in, read-only and excludes snapshots, answers to unseen quizzes and model context", async t => {
  const dir = await makeStorage(t);
  const left = await open(dir, "left/app"), right = await open(dir, "right/app");
  const one = await learn(left.study, "ONE");
  const two = await learn(right.study, "TWO");
  const three = await learn(right.study, "THREE");
  await left.study.grade({type:"answer", quizId:one.quizzes[0].id, index:1});
  right.study.select(two.id);
  await right.study.grade({type:"answer", quizId:two.quizzes[0].id, index:2});
  await right.study.grade({type:"answer", quizId:two.quizzes[0].id, index:1, attempt:1});
  const reopened = await open(dir, "left/app");
  const {study, calls} = reopened;
  assert.doesNotMatch(JSON.stringify(study.state()), /TWO|THREE/);
  await study.learning({action:"all"});
  const all = study.state().learning;
  assert.equal(all.foreign.length, 2);
  assert.doesNotMatch(JSON.stringify(all), /code-TWO|patch-TWO|answer-TWO|feedback-THREE|explanation-THREE/);
  const [topic] = all.topics;
  assert.equal(topic.term, "乘法");
  assert.equal(topic.projects, 2);
  assert.equal(topic.lessons, 3);
  assert.equal(topic.attempted, 2);
  assert.equal(topic.firstSolved, 1);
  const item = all.foreign.find(a => a.id === two.id);
  await study.learning({action:"preview", project:item.project, id:item.id});
  assert.match(JSON.stringify(study.state().learning.preview), /answer-TWO/);
  assert.doesNotMatch(JSON.stringify(study.state().learning.preview), /code-TWO|patch-TWO/);
  await study.learning({action:"preview", project:item.project, id:three.id});
  assert.doesNotMatch(JSON.stringify(study.state().learning.preview), /feedback-THREE|explanation-THREE|"correct"/);
  await study.run("quiz",{id:three.id});
  assert.equal(study.id, one.id);
  assert.equal(calls.length, 0);
  await study.run("ask",{question:"换 3 个呢？"});
  assert.doesNotMatch(calls[0].prompt,/TWO|THREE/);
  assert.match(calls[0].prompt,/ONE/);
  await study.learning({action:"local"});
  assert.doesNotMatch(JSON.stringify(study.state()), /TWO|THREE/);
  await right.study.remove(two.id);
  await study.learning({action:"all"});
  assert.equal(study.state().learning.topics[0].attempted,1);
});

test("topic prompts have explicit local preferences separate from independent attempts and language scopes", async t => {
  const dir = await makeStorage(t);
  const create = async (repo, filename = "src/cart.ts") => {
    const x = await open(dir, repo);
    await x.study.run("lesson", {ref:repo});
    const record = x.study.active;
    const step = { ...record.lesson.tour[0], path:filename,
      syntax: { term:"返回语句", meaning:"return 返回表达式的值。" } };
    await x.library.put({...record, lesson:{...record.lesson, tour:[step]}});
    return x;
  };
  const {study,calls} = await create("A");
  const id = study.id;
  const change = (value) => study.learning({action:"preference", id, step:0, value});
  await change("known");
  assert.equal(study.state().active.lesson.tour[0].preference, "known");
  const twin = await create("B", "index.tsx");
  assert.equal(twin.study.state().active.lesson.tour[0].preference, "known");
  const unrelated = await create("C", "index.swift");
  assert.equal(unrelated.study.state().active.lesson.tour[0].preference, undefined);
  assert.doesNotMatch(await fs.readFile(path.join(dir,"preferences-v1.json"),"utf8"),/A|返回语句|cart/);
  await change("less");
  assert.equal(study.state().active.lesson.tour[0].preference, "less");
  await change("reset");
  assert.equal(study.state().active.lesson.tour[0].preference, undefined);
  assert.equal(calls.length, 1);
  await study.learning({action:"example", id, step:0});
  assert.match(study.active.messages[0].question,/返回语句/);
  await study.learning({action:"quiz", id, step:0});
  assert.match(calls.at(-1).prompt, /"sourceQuestion":"[^"]*返回语句/);
  const quiz = study.active.quizzes[0];
  await study.grade({type:"reveal",quizId:quiz.id});
  await study.grade({type:"answer",quizId:quiz.id,index:1});
  await study.run("quiz", {sourceId:quiz.sourceId});
  assert.match(calls.at(-1).prompt, /"sourceQuestion":"[^"]*返回语句/);
  const learning = study.state().learning;
  assert.equal(learning.topics.find(t => t.term === "返回语句").attempted,0);
  assert.equal(learning.topics.find(t => t.term === "返回语句").revealed,1);
});

test("all-project summaries count repeated questions, skip corrupt records, refresh other windows' preferences", async t => {
  const dir = await makeStorage(t);
  const right = await open(dir, "other");
  const left = await open(dir, "mine");
  const question = "换个输入呢？";
  for (const x of [left, right]) {
    await x.study.run("lesson", {ref:"TOPIC"});
    await x.study.run("ask", {question});
  }
  const broken = {...right.study.active, id:"10000000-0000-0000-0000-000000000000", lesson:{...right.study.active.lesson,title:{}}};
  const file = path.join(right.library.dir, broken.id + ".json");
  await fs.writeFile(file,JSON.stringify(broken));
  await right.study.learning({action:"preference",id:right.study.id,value:"less"});
  assert.equal(left.study.state().active.preference,undefined);
  await left.study.learning({action:"all"});
  assert.equal(left.study.state().active.preference,"less");
  const {topics,skipped} = left.study.state().learning;
  assert.equal(skipped,1);
  assert.deepEqual(topics[0].repeated, [[question, 2]]);
  await right.study.learning({action:"preference",id:right.study.id,value:"reset"});
  await left.study.run("lesson", {ref:"further"});
  assert.equal(left.study.state().active.preference,undefined);
  await left.study.learning({action:"local"});
  assert.deepEqual(left.study.state().learning.topics[0].repeated,[]);
  assert.equal(await fs.readFile(file,"utf8"), JSON.stringify(broken));
});

test("closing a concept persists only for this open study, independently of global preferences", async t => {
  const dir = await makeStorage(t);
  const {study,calls} = await open(dir);
  await study.run("lesson", {ref:"topic"});
  await study.learning({action:"dismiss",id:study.id});
  study.select(study.id,"ask");
  study.select(study.id);
  assert.equal(study.state().active.dismissed,true);
  assert.equal((await open(dir)).study.state().active.dismissed,false);
  assert.equal(calls.length,1);
});

test("saved ranges show real lines on core and support, and stay attached to practice and examples", async t => {
  const dir = await makeStorage(t);
  const { library } = await open(dir);
  const snap = snapshot("range");
  snap.files[0].ranges = [{start:17,text:"if (count) {"},{start:18,text:"  return count * 2;\n}\nreturn 0;"}];
  const lesson = response("lesson","range",0);
  const core = {...lesson.tour[0],role:"core",startLine:17,endLine:19,
    syntax:{term:"条件返回",meaning:"先判断再返回。"}};
  const support = {...core,role:"support",line:20,startLine:20,endLine:20};
  lesson.tour = [core,support];
  const id = require("node:crypto").randomUUID();
  await library.put({id,createdAt:Date.now(),snapshot:snap,lesson,messages:[],quizzes:[]});
  const { study,calls } = await open(dir);
  const steps = study.state().active.lesson.tour;
  assert.deepEqual(steps[0].lines,["if (count) {","  return count * 2;","}"]);
  assert.deepEqual(steps[1].lines,["return 0;"]);
  await study.learning({id,step:0,action:"example"});
  assert.match(study.active.messages[0].question,/17–19/);
  await study.learning({id,step:0,action:"quiz"});
  assert.match(calls.at(-1).prompt,/sourceQuestion.*17–19/);
  assert.equal(study.active.lesson.tour[0].lines,undefined);
});

test("a saved block can span original and newly read lines of the same version", async t => {
  const { lessonBlock } = require("../src/evidence");
  const snap = snapshot("read");
  snap.files[0].hash = "original";
  const extra = { path:ref.path, side:"after", hash:"original",
    ranges:[{start:17,text:"if (count) {"},{start:19,text:"}"}] };
  snap.supplements=[extra];
  const step={...ref,startLine:17,endLine:19};
  assert.deepEqual(lessonBlock(snap,step)?.lines,["if (count) {","return count * 2; // code-read","}"]);
  assert.equal(sourceAt(snap,ref.path,19,"after").file.ranges[0].start,17);
  assert.equal(snap.files[0].ranges[0].start,18);
  for (const wrong of [{hash:"changed"},{side:"before"}]) {
    assert.equal(lessonBlock({...snap,supplements:[{...extra,...wrong}]},step),undefined);
  }
});
