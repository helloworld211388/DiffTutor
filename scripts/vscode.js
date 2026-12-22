const { chromium } = require("playwright-core");
const fs = require("node:fs");
const path = require("node:path");
const { spawn, execFileSync } = require("node:child_process");
const { setTimeout: wait } = require("node:timers/promises");
const { once } = require("node:events");
const { version } = require("../package.json");
const binary = process.env.TEST_CODE_BINARY || "/Applications/Visual Studio Code.app/Contents/MacOS/Code";
const cli = process.env.TEST_CODE_CLI || "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code";
const vsix = path.resolve("git-diff-explainer-" + version + ".vsix");

function env() {
  return Object.fromEntries(Object.entries(process.env).filter(([k]) =>
    !/API_?KEY|VSCODE|ELECTRON|OPENAI|ANTHROPIC/i.test(k)));
}

function install(base, archive = vsix) {
  fs.mkdirSync(base, {recursive: true});
  const options = ["--user-data-dir", path.join(base,"installer"), "--extensions-dir", path.join(base,"extensions")];
  execFileSync(cli, [...options, "--install-extension", archive, "--force"], {env:env(), timeout:60000});
}

async function poll(fn,ms = 20000,description="UI") {
  const start = Date.now();
  while (Date.now() - start < ms) {
    const result = await fn();
    if (result) return result;
    await wait(40);
  }
  throw Error("Timeout " + description);
}

async function launch(base, name, folder, settings={}, width=1440, height=950) {
  const profile = path.join(base, name);
  fs.mkdirSync(path.join(profile, "User"), {recursive:true});
  fs.writeFileSync(path.join(profile,"User/settings.json"), JSON.stringify({
    "workbench.startupEditor":"none","window.restoreWindows":"none","extensions.autoUpdate":false,
    "security.workspace.trust.enabled":false,"git.openRepositoryInParentFolders":"never",
    "update.mode":"none","telemetry.telemetryLevel":"off", "workbench.tips.enabled":false,
    "workbench.colorTheme":"Default Dark Modern", "workbench.secondarySideBar.defaultVisibility":"hidden",
    "workbench.welcomePage.walkthroughs.openOnInstall":false,"chat.disableAIFeatures":true,
    "editor.accessibilitySupport":"off","editor.minimap.enabled":false,"git.autofetch":false,"files.autoSave":"off",
    "window.commandCenter":false, "window.newWindowProfile":"Default",
    ...settings,
  }));
  const portFile = path.join(profile, "DevToolsActivePort");
  fs.rmSync(portFile,{force:true});
  const log = fs.openSync(path.join(profile,"app.log"),"a");
  const app = spawn(binary, ["--locale=en","--user-data-dir="+profile, "--extensions-dir="+path.join(base,"extensions"),
    "--remote-debugging-port=0","--skip-welcome","--skip-release-notes","--disable-workspace-trust",
    "--disable-telemetry","--disable-updates","--new-window",fs.realpathSync(folder)],{env:env(),stdio:["ignore",log,log]});
  fs.closeSync(log);
  let browser;
  async function stop() {
    if (browser?.isConnected()) await browser.close();
    if (app.exitCode === null && app.signalCode === null) {
      app.kill("SIGTERM");
      await Promise.race([once(app,"exit"),wait(4000)]);
    }
  }
  try {
    const port = await poll(()=>fs.existsSync(portFile) && fs.readFileSync(portFile,"utf8").split("\n")[0],15000,"CDP");
    browser = await chromium.connectOverCDP("http://127.0.0.1:"+port);
    const page = await poll(()=>browser.contexts()[0].pages().find(p=>p.url().includes("workbench")),25000,"workbench");
    page.setDefaultTimeout(7500);
    await page.locator(".monaco-workbench").waitFor({state:"visible",timeout:25000});
    await page.setViewportSize({width,height});
    const failures = [];
    page.on("pageerror",e=>failures.push(e.message));
    async function command(title) {
      await page.keyboard.press("F1");
      const input = page.locator(".quick-input-widget:visible input.input").first();
      await input.waitFor();
      await input.fill(">"+title);
      const choices = page.locator(".quick-input-widget:visible .monaco-list-row");
      await choices.filter({hasText:title}).first().waitFor();
      await page.keyboard.press("Enter");
    }
    async function frame() {
      return poll(async ()=>{
        for(const f of page.frames()) {
          if(f.url().includes("vscode-webview") && await f.locator("#root .app, #root [data-testid]").count().catch(()=>0)) return f;
        }
      },15000,"webview");
    }
    async function board() {
      await command(require("../package.nls.json")["command.open"]);
      return frame();
    }
    return {page,app,profile,command,board,frame,stop,failures};
  } catch(error) { await stop(); throw error; }
}
module.exports={ launch, install, poll, wait, vsix };
