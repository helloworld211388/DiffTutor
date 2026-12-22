const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { poll, wait } = require("./vscode");

function logs(profile) {
  const root = path.join(profile,"logs");
  return fs.readdirSync(root,{recursive:true}).filter(f=>f.endsWith("DiffTutor.log")).sort()
    .map(f=>fs.readFileSync(path.join(root,f),"utf8")).join("\n");
}

function actions(win, frame, out) {
  const page = win.page;
  const test = name => frame.getByTestId(name);
  const click = name => test(name).first().click();
  const shot = async name => {
    await wait(250);
    await page.screenshot({path:path.join(out,name+".png")});
  };
  async function expect(item, timeout=105000) {
    await item.or(test("error")).first().waitFor({timeout});
    if (await test("error").isVisible()) throw Error(await test("error").innerText());
  }
  async function lesson(history, previous=0) {
    const old = previous ? await test("lesson-title").innerText() : "";
    const start = Date.now();
    if (history) {
      await click("commit");
      await page.locator(".quick-input-widget:visible .monaco-list-row").first().waitFor();
      await page.keyboard.press("Enter");
    } else await click("workspace");
    if (previous) {
      await poll(async()=>await test("error").isVisible() || await test("lesson-title").innerText() !== old,12000);
    }
    await expect(test("summary"));
    return Date.now()-start;
  }
  async function ask(question, index) {
    if (!await test("ask-input").isVisible()) await click("tab-ask");
    await test("ask-input").fill(question);
    await click("ask-send");
    await expect(test("answer-text").nth(index));
    return test("answer-text").nth(index).innerText();
  }
  async function openHistory() {
    if (!await test("history-search").isVisible()) await click("history-toggle");
  }
  async function closeHistory() {
    if (await frame.locator(".app").evaluate(n=>n.clientWidth)<=740 && await test("history-search").isVisible()) {
      await click("history-toggle");
    }
  }
  async function practice(id) {
    await openHistory();
    await click("history-questions");
    await frame.locator(`[data-testid=history-practice][data-id="${id}"]`).click();
    await expect(test("quiz-stem"));
    return {
      stem: await test("quiz-stem").innerText(),
      options: await frame.locator("label.option").allInnerTexts(),
    };
  }
  async function submit(index, twice=false) {
    const choice = frame.locator("label.option").nth(index);
    await choice.click();
    if (twice) await test("submit").dblclick();
    else await click("submit");
    await expect(test("feedback"));
    return test("feedback").innerText();
  }
  async function source(link) {
    const location = await link.evaluate(n=>({path:n.dataset.path,line:+n.dataset.line,
      ...(n.dataset.side ? {side:n.dataset.side} : {})}));
    const matcher = /source (\S+) · line (\d+) · verified (\w+)/g;
    const matches = () => [...logs(win.profile).matchAll(matcher)];
    const n = matches().length;
    await link.click();
    await poll(async()=>matches().length>n || await test("error").isVisible(),9000,"editor source selection");
    if (await test("error").isVisible()) throw Error(await test("error").innerText());
    const [,scheme,line,verified] = matches().at(-1);
    assert.equal(+line,location.line);
    assert.equal(verified,"true");
    return {...location,scheme,verified:true};
  }
  return {test,click,shot,expect,lesson,ask,openHistory,closeHistory,practice,submit,source};
}

function records(profile) {
  const { publisher, name } = require("../package.json");
  const root = path.join(profile, "User/globalStorage", publisher + "." + name, "history-v2");
  return fs.readdirSync(root,{recursive:true}).filter(f=>f.endsWith(".json"))
    .map(f=>JSON.parse(fs.readFileSync(path.join(root,f)))).sort((a,b)=>b.createdAt-a.createdAt);
}

module.exports={actions,logs,records};
