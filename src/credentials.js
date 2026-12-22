const { tr } = require("./i18n");
const { services, serviceFor } = require("./providers");
const { settingsFor } = require("./settings");

const legacy = "gitDiffExplainer.apiKey";
const slot = s => "difftutor.key." + s.id + "." + s.baseUrl;

async function save(context, s, value) {
  await context.secrets.store(slot(s), value);
  if (s.id === "api") await context.secrets.delete(legacy);
  return value;
}

async function promptKey(vscode, context, s) {
  const value = (await vscode.window.showInputBox({
    title: s.label + " · " + s.baseUrl,
    prompt: tr("credentials"),
    password: true, ignoreFocusOut: true,
  }))?.trim();
  if (value) return save(context, s, value);
}

async function resolveApiKey(vscode, context, s, env = process.env) {
  if (!s.address) throw Error(tr("cliOnly"));
  const stored = await context.secrets.get(slot(s));
  if (stored) return stored;
  if (s.id === "api") {
    const previous = await context.secrets.get(legacy);
    if (previous) {
      const yes = tr("oldKey");
      const choice = await vscode.window.showWarningMessage(tr("reuseKey", s.baseUrl),
        { modal:true, detail:tr("oldKeyWarning") }, yes, tr("newKey"));
      if (!choice) return;
      return choice === yes ? save(context, s, previous) : promptKey(vscode, context, s);
    }
  }
  if (s.baseUrl === s.official && env[s.env]?.trim()) return env[s.env].trim();
  return promptKey(vscode, context, s);
}

async function manageKey(vscode, context, action) {
  const settings = settingsFor(vscode);
  let s = serviceFor(settings);
  if (!s.address) {
    const chosen = await vscode.window.showQuickPick(Object.entries(services).filter(([,v]) => v.address)
      .map(([id,v]) => ({ id, label:v.label })), { title:tr("chooseApi") });
    if (!chosen) return;
    s = serviceFor(settings, chosen.id);
  }
  if (action === "clear") {
    await context.secrets.delete(slot(s));
    if (s.id === "api") await context.secrets.delete(legacy);
    vscode.window.showInformationMessage(tr("clearedKey", s.label, s.baseUrl));
  } else if (await promptKey(vscode, context, s)) {
    vscode.window.showInformationMessage(tr("savedKey", s.label));
  }
}

module.exports = { resolveApiKey, manageKey };
