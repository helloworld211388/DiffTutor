const { tr } = require("./i18n");
const { settingsFor } = require("./settings");

const { services, serviceFor, apiBase, validModel } = require("./providers");
const { checkedUrl } = require("./http");
const { catalogue, resolveEffort, effortLabel } = require("./effort");

function display(settings) {
  const id = settings.get("provider") ?? "codex";
  if (!Object.hasOwn(services, id)) return { provider: tr("unknown"), model: tr("chooseAgain") };
  const s = services[id];
  const model = settings.get(s.field)?.trim();
  let host;
  if (s.address) {
    try { host = new URL(serviceFor(settings, id).baseUrl).host; }
    catch { host = tr("badUrl"); }
  }
  return {
    host, provider: s.label,
    model: model && validModel(id, model) ? model : s.address ? tr("unset") : tr("cliDefault"),
  };
}

async function cachedModels(home) {
  return (await catalogue(home)).map(m => m.slug);
}

function serviceItems(settings) {
  return Object.entries(services).map(([id, s]) => {
    const current = settings.get("provider") === id;
    const model = settings.get(s.field)?.trim();
    let detail = s.detail;
    if (s.address) {
      try { detail = new URL(serviceFor(settings, id).baseUrl).host; }
      catch { detail = tr("badUrl"); }
      if (id === "chat") detail += " · Chat Completions";
    }
    return {
      id, label: (current ? "$(check) " : s.address ? "$(cloud) " : "$(terminal) ") + s.label,
      description: [model && validModel(id, model) ? model : "", detail].filter(Boolean).join(" · "),
    };
  });
}

function addressItems(service, target) {
  if (!service.address) return [];
  const gateway = "https://opencode.ai/inference/" + service.gateway;
  const options = [{ label: tr("changeUrl"), id: "@url", description: target || tr("badUrl") }];
  if (target !== gateway) options.push({ label: tr("useOpenCode"), id: "@opencode", url: gateway });
  if (target !== service.official) options.push({ label: tr("official"), id: "@official", url: service.official });
  return options;
}

async function optionsFor(settings, store) {
  let service;
  try { service = serviceFor(settings); }
  catch { return { levels:[] }; } // Keep the address repair menu accessible.
  return resolveEffort(service, store);
}

async function modelDisplay(settings, store) {
  const { levels, effort } = await optionsFor(settings, store);
  return {
    ...display(settings), effort: levels.length ? effortLabel(effort) : undefined,
    effortSet: !!effort, effortTitle: /^\d+$/.test(levels[0]) ? tr("reasoningBudget") : tr("effort"),
  };
}

async function chooseModel(vscode, context) {
  const settings = settingsFor(vscode);
  const update = (name, value) => settings.update(name, value, vscode.ConfigurationTarget.Global);
  const pick = (items, title) => vscode.window.showQuickPick(items, { title, ignoreFocusOut: true, matchOnDescription: true });
  const current = display(settings);
  const { levels, effort, key: effortKey } = await optionsFor(settings, context.globalState);
  const group = label => ({ label, kind: vscode.QuickPickItemKind?.Separator ?? -1 });
  const budget = /^\d+$/.test(levels[0]);
  const providerId = settings.get("provider") ?? "codex";
  const client = services[providerId];
  const hasDefaultModel = client && !client.address && !validModel(providerId, settings.get(client.field)?.trim());
  const title = [current.provider, current.model, current.host].filter(Boolean).join(" · ");
  const action = await pick([
    ...(levels.length ? [
      group(budget ? tr("reasoningBudget") : tr("effort")),
      ...["auto", ...levels].map(key => ({
        key, label: (key === (effort || "auto") ? "$(check) " : "") + effortLabel(key),
        description: key === "auto" ? tr("autoHelp") : budget ? "" : key,
      })),
      group(tr("modelSettings")),
    ] : []),
    { label: tr("switchProvider"), id: "switch",
      description: levels.length ? "" : hasDefaultModel ? tr("chooseFirst") : tr("providerControls") },
    ...(current.host ? [{ label: tr("setKey"), id: "setApiKey", description: current.host }] : []),
    { label: tr("common"), id: "settings", description: tr("commonHelp") },
    { label: tr("advanced"), id: "advanced", description: tr("advancedHelp") },
  ], title);
  if (!action) return;
  if (action.key) {
    await context.globalState.update(effortKey, action.key === "auto" ? undefined : action.key);
    return;
  }
  if (action.id === "settings" || action.id === "advanced") {
    return vscode.commands.executeCommand("workbench.action.openSettings",
      "@ext:" + context.extension.id + (action.id === "advanced" ? " @tag:advanced" : ""));
  }
  if (action.id === "setApiKey") return vscode.commands.executeCommand("gitDiffExplainer.setApiKey");

  const all = serviceItems(settings);
  const selected = await pick([
    group(tr("clients")), ...all.filter(x => !services[x.id].address),
    group("API Key"), ...all.filter(x => services[x.id].address),
  ], tr("pickProvider") + title);
  if (!selected) return;

  const provider = selected.id;
  const service = services[provider];
  const { label, address, field } = service;
  const original = address && settings.get(address);
  let baseUrl = original;
  const active = settings.get(field)?.trim() || "";
  const cache = provider === "codex" ? await cachedModels() : [];
  let key, recent, id;
  while (true) {
    let target;
    try { if (address) target = apiBase(service, baseUrl); } catch { /* Offer a way to repair it. */ }
    key = "recent." + provider + (address ? "." + target : "");
    recent = context.globalState.get(key, []) || [];
    const items = [];
    if (!address) items.push({ label: tr("cliModel"), id: "", description: active ? "" : tr("configured") });
    if (target || !address) {
      const models = new Set([...(baseUrl === original ? [active] : []), ...recent, ...cache]);
      for (const value of models) {
        if (!validModel(provider, value)) continue;
        items.push({ label: value, id: value,
          description: value === active ? tr("configured") : recent.includes(value) ? tr("recent") : tr("localCache") });
      }
      items.push({ label: tr("enterModel") });
    }
    const detail = address ? target || tr("checkUrl") : provider === "opencode" ? tr("modelFormat") : tr("localSignIn");
    const chosen = await pick([...items, ...addressItems(service, target)], label + " · " + detail);
    if (!chosen) return;
    if (chosen.url) { baseUrl = chosen.url; continue; }
    if (chosen.id !== "@url") { id = chosen.id; break; }
    const value = await vscode.window.showInputBox({
      title: label + tr("base"), value: target || "", ignoreFocusOut: true,
      prompt: tr("https"),
      validateInput: v => { try { checkedUrl(v); } catch (e) { return e.message; } },
    });
    if (!value) return;
    baseUrl = checkedUrl(value);
  }
  if (id === undefined) {
    id = (await vscode.window.showInputBox({
      title: label + tr("modelId"), ignoreFocusOut: true,
      prompt: provider === "opencode" ? tr("format") : tr("modelName"),
      validateInput: text => validModel(provider, text.trim()) ? undefined : tr("invalidModel"),
    }))?.trim();
    if (!id) return;
  }
  const switched = settings.get("provider") !== provider;
  const changedUrl = address && baseUrl !== original;
  if (address && (switched || id !== active || changedUrl)) {
    const ok = tr("useApi");
    const response = await vscode.window.showWarningMessage(
      tr("apiConfirm", checkedUrl(baseUrl), id),
      { modal: true, detail: tr("apiWarning") }, ok);
    if (response !== ok) return;
    if (settingsFor(vscode).get(address) !== original) throw Error(tr("urlChanged"));
  } else if (!address && provider !== "codex" && switched) {
    const ok = tr("useClient");
    const response = await vscode.window.showWarningMessage(tr("clientConfirm", label), {
      modal: true, detail: tr("clientWarning", serviceFor(settings, provider).executable),
    }, ok);
    if (response !== ok) return;
  }
  if (changedUrl) await update(address, baseUrl);
  if (id !== active) await update(field, id);
  if (switched) await update("provider", provider);
  if (id) await context.globalState.update(key, [...new Set([id, ...recent])].slice(0, 8));
}

module.exports = { chooseModel, cachedModels, catalogue, display, modelDisplay };
