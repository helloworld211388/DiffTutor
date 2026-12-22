const { tr, getLanguage } = require("./i18n");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");

function validModel(id, model) {
  if (typeof model !== "string" || !/^[\p{L}\p{N}][\p{L}\p{N}._:/@+-]{0,159}$/u.test(model) || /^(sk-|AIza|ghp_)/i.test(model)) return false;
  if (id === "opencode") return /^[^/]+\/.+/.test(model);
  return id !== "geminiApi" || /^[\w.-]+$/.test(model);
}

// Only look at the public model catalogue, never at auth.json or CLI configuration.
async function catalogue(home = process.env.CODEX_HOME || path.join(os.homedir(), ".codex")) {
  try {
    if (!path.isAbsolute(home)) return [];
    const file = path.join(home, "models_cache.json");
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) return [];
    const { models } = JSON.parse(await fs.readFile(file, "utf8"));
    return models.filter(m => m?.visibility === "list" && typeof m.slug === "string" && validModel("codex", m.slug));
  } catch { return []; }
}

const labels = {
  auto:tr("auto"), none:tr("none"), minimal:tr("minimal"), low:tr("low"), medium:tr("medium"), high:tr("high"), xhigh:tr("xhigh"), max:tr("max"),
};
const basic = ["low", "medium", "high"];
const extended = [...basic, "xhigh"];

function effortLabel(value = "auto") {
  return labels[value] || tr("tokenLimit", Number(value).toLocaleString(getLanguage()));
}

// Exact model IDs only. A compatible request format does not establish the
// capabilities of a proxy, an arbitrary model alias or a CLI's default model.
function openai(model, chat) {
  if (model === "gpt-6.3-astra") return chat ? extended : [...extended, "max"];
  if (/^gpt-6(?:\.[12])?-(?:astra|sol|luna)$/.test(model)) return extended;
  if (/^gpt-5\.6(?:-sol|-luna)?$/.test(model)) return chat ? ["none", ...extended] : ["none", ...extended, "max"];
  if (/^gpt-5\.(?:2|4(?:-mini|-nano)?|5)$/.test(model)) return ["none", ...extended];
  if (model === "gpt-5.1") return ["none", ...basic];
  if (/^gpt-5(?:-mini|-nano)?$/.test(model)) return ["minimal", ...basic];
  if (["o3","o4-mini"].includes(model)) return basic;
  return [];
}

function claude(model) {
  if (/^claude-(?:opus-4-[78]|(?:opus|sonnet|haiku)-5-[56]|fable-5-2)$/.test(model)) return [...extended,"max"];
  if (/^claude-(?:opus|sonnet)-4-6$/.test(model)) return [...basic,"max"];
  if (/^claude-opus-4-5(?:-20251101)?$/.test(model)) return basic;
  return [];
}

function gemini(model) {
  if (model === "gemini-helium") return ["minimal", ...extended];
  if (["gemini-4-neon","gemini-4-hydrogen"].includes(model)) return extended;
  if (["gemini-4-carbon","gemini-3.8-flash","gemini-3.1-pro-preview"].includes(model)) return basic;
  if (model === "gemini-3-pro-preview") return ["low","high"];
  if (/^gemini-(?:3-flash-preview|3\.1-flash-lite(?:-preview)?|3\.5-flash-lite|3\.6-flash)$/.test(model)) return ["minimal",...basic];
  if (/^gemini-2\.5-(?:pro|flash|flash-lite)$/.test(model)) return ["1024","4096","8192"];
  return [];
}

function thinkingConfig(effort) {
  if (!effort) return {};
  return { thinkingConfig: /^\d+$/.test(effort)
    ? { thinkingBudget:Number(effort) } : { thinkingLevel:effort.toUpperCase() } };
}

async function supported({ id, model, baseUrl, official }, home) {
  if (!validModel(id, model) || (baseUrl && baseUrl !== official)) return [];
  switch (id) {
    case "codex": {
      const entry = (await catalogue(home)).find(m => m.slug === model);
      const levels = entry?.supported_reasoning_levels;
      // Delegation modes conflict with the tutor's single, tool-free request.
      return Array.isArray(levels) ? Object.keys(labels).filter(key =>
        key !== "auto" && levels.some(l => l?.effort === key)) : [];
    }
    case "api": case "chat": return openai(model, id === "chat");
    case "claude": case "anthropic": return claude(model);
    case "gemini": case "geminiApi": return gemini(model);
    case "opencode": {
      const [vendor, name] = model.split("/");
      if (model !== vendor + "/" + name) return [];
      if (vendor === "openai" && openai(name).length) return basic;
      if (vendor === "anthropic" && claude(name).length) return basic;
      return [];
    }
    default: return [];
  }
}

async function resolveEffort(service, store, home) {
  const levels = await supported(service, home);
  if (!levels.length) return { levels };
  const key = "effort." + JSON.stringify([service.id, service.baseUrl || service.executable, service.model]);
  const value = store?.get(key);
  return { key, levels, effort: levels.includes(value) ? value : undefined };
}

module.exports = { validModel, catalogue, resolveEffort, effortLabel, thinkingConfig };
