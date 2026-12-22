const test = require("node:test");
const assert = require("node:assert/strict");
const { teach } = require("../src/tutor");

const decision = { path: "src/time.ts", side:"after", line: 84 };
const caller = { path: "cli.ts", side:"after", line: 7 };
const snapshot = {
  label: "提交 abcdef", revision: "abcdef", stats: { files: 1, additions: 1, deletions: 1 },
  diff: "@@ -84 +84 @@\n-return seconds;\n+return seconds * 1000;",
  files: [
    { path: decision.path, side: "after", hash: "private-hash", ranges: [
      { start: 1, text: "// helper\n" },
      { start: 83, text: "export function delay(seconds) {\nreturn seconds * 1000;\n}" },
    ] },
    { path: caller.path, side: "after", ranges: [{ start: 7, text: "setTimeout(run, delay(3));" }] },
  ],
  truncated: true,
};
const lesson = {
  title: "定时器的时间单位", summary: "原来等待 3 毫秒，现在等待 3 秒。",
  concept: "单位换算", why: "定时器按毫秒计时。",
  tour: [
    { ...decision, role:"core", startLine:83, endLine:85, syntax:{term:"返回值",meaning:"秒换算成毫秒。"}, title: "换算单位", body: "乘以 1000" },
    { ...caller, role:"support", startLine:7, endLine:7, syntax:{term:"函数调用",meaning:"结果用作等待时间。"}, title: "设置定时器", body: "使用换算后的时间" },
  ],
  takeaways: ["核对参数单位"],
};
const ask = { answer: "输入 3 得到 3000。", refs: [decision, caller] };
const quiz = {
  stem: "输入 5 秒时，传入多少毫秒？", options: ["5", "5000", "500"],
  correct: 1, explanation: "5 × 1000 = 5000",
  feedback: ["漏了单位换算", "秒转毫秒应乘 1000", "只乘了 100"], refs: [decision],
};

function reply(action, response, options = {}) {
  return teach({ action, snapshot, generate: async () => JSON.stringify(response), ...options });
}

test("lesson includes only numbered snapshot sources before the diff, and signals omissions", async () => {
  const { signal } = new AbortController();
  const output = await teach({
    action: "lesson", snapshot, signal, language: "French", messages: [{ question: "unrelated" }],
    generate: async ({ prompt, schema, signal: received }) => {
      assert.equal(received, signal);
      assert.match(prompt, /French/);
      assert.match(prompt, /已截断/);
      assert.match(prompt, /after: src\/time\.ts/);
      assert.match(prompt, /84: return seconds \* 1000;/);
      assert.doesNotMatch(prompt, /private-hash|unrelated/);
      assert.ok(prompt.includes(snapshot.diff));
      const caller = prompt.indexOf("7: setTimeout");
      assert.ok(caller >= 0 && caller < prompt.indexOf(snapshot.diff));
      assert.deepEqual(schema.required, Object.keys(lesson));
      assert.equal(schema.additionalProperties, false);
      assert.equal(schema.properties.tour.items.additionalProperties, false);
      return JSON.stringify(lesson);
    },
  });
  assert.deepEqual(output, lesson);
});

test("follow-ups carry the original snapshot, lesson and recent conversation without leaking thread IDs", async () => {
  const messages = [{ id: "private-id", question: "传入 3 呢？", ...ask }];
  const question = "如果改成 4 呢？";
  const output = await teach({
    action: "ask", snapshot, lesson, messages, question,
    generate: async ({ prompt, schema }) => {
      for (const text of [snapshot.diff, lesson.summary, messages[0].question, ask.answer, question]) {
        assert.ok(prompt.includes(text), text);
      }
      assert.ok(!prompt.includes(messages[0].id));
      assert.deepEqual(schema.required, Object.keys(ask));
      return JSON.stringify(ask);
    },
  });
  assert.deepEqual(output, ask);
});

test("quiz focuses on the selected historical question even after subsequent questions", async () => {
  const sourceQuestion = "毫秒怎么算？";
  const messages = [
    { ...ask, question: sourceQuestion },
    ...Array.from({ length: 7 }, (_, i) => ({ question: "irrelevant" + i, ...ask })),
  ];
  const output = await teach({
    action: "quiz", snapshot, lesson, messages, sourceQuestion,
    generate: async ({ prompt, schema }) => {
      assert.ok(prompt.includes(sourceQuestion) && prompt.includes(ask.answer));
      assert.doesNotMatch(prompt, /irrelevant/);
      assert.deepEqual(schema.required, Object.keys(quiz));
      return JSON.stringify(quiz);
    },
  });
  assert.deepEqual(output, quiz);
});

test("deleted sources keep their previous line numbers and may be cited", async () => {
  const quiz = { stem:"题干",options:["1","2","3"],correct:0,feedback:["对","错","错"], explanation:"原因",refs:[{...decision,side:"before"}] };
  const before = { ...snapshot, files: [{ ...snapshot.files[0], side: "before" }] };
  const output = await teach({
    action: "quiz", snapshot: before, lesson,
    generate: async ({ prompt }) => {
      assert.ok(prompt.includes("before: src/time.ts"));
      return JSON.stringify(quiz);
    },
  });
  assert.deepEqual(output, quiz);
});

test("every reference is verified against the exact captured file and nonblank numbered ranges", async () => {
  for (const path of ["../outside", "/tmp/data", "C:\\temp", "./src/time.ts", "missing.ts"]) {
    await assert.rejects(reply("ask", { ...ask, refs: [decision, { ...decision,path }] }), /位置/);
  }
  for (const line of [-1, 0, 2, 50, 86]) {
    await assert.rejects(reply("quiz", { ...quiz, refs: [{ ...decision, line }] }), /位置/);
  }
  const tour = [{ ...lesson.tour[0], line: caller.line }];
  await assert.rejects(reply("lesson", { ...lesson, tour }), /位置/);
});

test("bad JSON, unexpected fields, incomplete answers and ambiguous quiz keys fail safely", async () => {
  await assert.rejects(reply("ask", null, { generate: async () => "SECRET" }),
    error => /JSON/.test(error.message) && !error.message.includes("SECRET"));
  for (const fields of [{ tour: [] }, { extra: true }, { title: " " }, { why: null }]) {
    await assert.rejects(reply("lesson", { ...lesson, ...fields }), /格式/);
  }
  for (const fields of [{ refs: [] }, { refs: [{ ...decision, line: "84" }] }, { answer: "" }]) {
    await assert.rejects(reply("ask", { ...ask, ...fields }), /格式/);
  }
  for (const fields of [
    { correct: -1 }, { correct: 3 }, { correct: 1.5 }, { feedback: ["1", "2"] },
    { options: ["5", "5 ", "50"] }, { options: ["5", "50"], feedback: ["a", "b"] },
  ]) {
    await assert.rejects(reply("quiz", { ...quiz, ...fields }), /格式|选项/);
  }
});

test("abort before sending or during generation cannot produce a completed lesson", async () => {
  const controller = new AbortController();
  let sent = 0;
  const generate = async () => {
    sent++;
    controller.abort();
    return JSON.stringify(lesson);
  };
  for (let n = 0; n < 2; n++) {
    await assert.rejects(teach({ signal: controller.signal, action: "lesson", snapshot, generate }),
      { name: "AbortError" });
  }
  assert.equal(sent, 1);
});

test("each guide step includes one practical language hint without weakening strict validation", async () => {
  const syntax = { term: "返回语句", meaning: "把算出的毫秒数交给调用方。" };
  const detailed = {...lesson, tour:lesson.tour.map(s => ({...s,syntax}))};
  const seen = await teach({action:"lesson",snapshot,generate:async ({schema,prompt})=>{
    assert.deepEqual(schema.properties.tour.items.properties.syntax.required,["term","meaning"]);
    assert.match(prompt,/syntax/);
    return JSON.stringify(detailed);
  }});
  assert.deepEqual(seen,detailed);
  for(const wrong of [{term:"x"}, {...syntax,extra:true}, {...syntax,meaning:" "}]){
    await assert.rejects(reply("lesson",{...lesson,tour:[{...lesson.tour[0],syntax:wrong}]}),/格式/);
  }
});

test("a tour can be one change or a longer chain, with the same compact teaching rules", async () => {
  const files = [{ path: "chain.js", side: "after", ranges: [{ start: 1, text: "a()\nb()\nc()\nd()\ne()\nf()" }] }];
  const tour = Array.from({ length: 6 }, (_, i) => ({
    path: "chain.js", side:"after", startLine:i+1, endLine:i+1, line: i + 1, title: "步骤 " + i, body: "说明当前操作",
    role: i === 0 ? "core" : "support", syntax: { term: "调用", meaning: "调用无参函数。" },
  }));
  const run = steps => teach({
    action: "lesson", snapshot: { ...snapshot, files },
    generate: ({ prompt, schema }) => {
      assert.deepEqual(schema.properties.tour.items.properties.role.enum, ["core", "support"]);
      assert.doesNotMatch(prompt, /2–4|前四步/);
      assert.match(prompt, /core.*support/);
      return JSON.stringify({ ...lesson, tour: steps });
    },
  });
  for (const steps of [tour.slice(0, 1), tour]) assert.deepEqual((await run(steps)).tour, steps);
  await assert.rejects(run(tour.slice(1)), /关键/);
  await assert.rejects(run([...tour, { ...tour[0], role: "other" }]), /格式/);
  await assert.rejects(run([...tour, { ...tour[0], line: 7 }]), /位置/);
});

test("a lesson cites a complete, continuous block including its focus, without filling snapshot gaps", async () => {
  const block = { ...lesson.tour[0], startLine:83, endLine:85, role:"core",
    syntax:{term:"函数返回", meaning:"先乘再返回给调用者。"} };
  const run = (change, snap = snapshot) => reply("lesson", { ...lesson, tour:[{...block,...change}] }, {snapshot:snap});
  assert.deepEqual((await run({})).tour,[block]);
  await assert.rejects(run({startLine:undefined,endLine:undefined}),/格式/);
  await assert.rejects(run({side:undefined}),/格式/);
  await teach({ action:"lesson",snapshot,generate({schema}) {
    for (const field of ["startLine","line","endLine"]) assert(schema.properties.tour.items.required.includes(field));
    return JSON.stringify({...lesson,tour:[block]});
  }});
  for (const change of [{startLine:85},{endLine:83},{startLine:1},{endLine:86},{endLine:1e9}])
    await assert.rejects(run(change), /范围|位置/);
  const after = {...snapshot.files[0],ranges:[{start:83,text:"open"},{start:84,text:"middle\nclose"}]};
  const before = {...after,side:"before",ranges:[{start:84,text:"old"}]};
  const saved = {...snapshot,format:3,files:[after],previous:[before],
    coverage:{omitted:[],diffPartial:[],sourcePartial:[]}};
  assert.equal((await run({side:"after"}, saved)).tour[0].endLine,85);
  await assert.rejects(run({side:"before"},saved), /范围|位置/);
  await assert.rejects(run({side:"after",startLine:83,line:84,endLine:110},saved),/范围|位置/);
});
