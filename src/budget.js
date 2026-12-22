const { tr } = require("./i18n");
const { catalogue } = require("./models");
const { settingsFor } = require("./settings");

const modes = {
  quick: { title: tr("quick"), help: tr("quickHelp"), ceiling: 8000, share: 0.12, files: 40 },
  smart: { title: tr("smart"), help: tr("smartHelp"), ceiling: 48000, share: 0.25, files: 80 },
  deep: { title: tr("deep"), help: tr("deepHelp"), ceiling: 96000, share: 0.6, files: 160 },
};

function readingMode(settings) {
  const value = settings.get("readingMode");
  return Object.hasOwn(modes, value) ? value : "smart";
}

async function chooseReading(vscode) {
  const settings = settingsFor(vscode);
  const active = readingMode(settings);
  const choice = await vscode.window.showQuickPick(Object.entries(modes).map(([id, m]) => ({
    id, label: m.title, description: id === active ? tr("current") : "", detail: m.help,
  })), { title: tr("readingTitle"), ignoreFocusOut: true });
  if (choice) await settings.update("readingMode", choice.id, vscode.ConfigurationTarget.Global);
}

let tokenizer;
function tokens(text) {
  if (!tokenizer) {
    // The VSIX contains the offline encoding. A clean source checkout uses npm.
    try { tokenizer = require("../dist/tokens.cjs"); }
    catch (err) {
      if (err.code !== "MODULE_NOT_FOUND") throw err;
      tokenizer = require("gpt-tokenizer/encoding/o200k_base");
    }
  }
  return tokenizer.countTokens(text, { disallowedSpecial: new Set() });
}

function requestSize({ prompt, schema }) {
  return tokens(prompt) + tokens(JSON.stringify(schema));
}

async function readingPlan(settings = { get: () => undefined }, home) {
  const mode = readingMode(settings);
  const { files, share, ceiling } = modes[mode];
  const positive = n => Number.isSafeInteger(n) && n > 0 ? n : 0;
  const manual = positive(settings.get("contextWindowTokens"));
  const model = settings.get("codexModel")?.trim();
  const entry = model && (settings.get("provider") ?? "codex") === "codex" &&
    (await catalogue(home)).find(m => m.slug === model);
  const known = positive(entry?.context_window);
  const window = Math.min(manual || known || 32768, known || Infinity);
  const source = manual && window === manual ? "manual" : known ? "catalogue" : "estimate";
  if (window < 4096) throw Error(tr("budgetError"));
  // Keep space for the response, provider framing and tokenizer differences.
  // Check the actual prompt + schema again immediately before every call.
  const margin = Math.max(2048, Math.ceil(window * 0.15));
  const inputTokens = window - margin;
  const codeTokens = Math.min(inputTokens - 1200, ceiling, Math.max(6000, Math.floor(window * share)));
  // Bound the first pass before tokenizing. Diff and source share this space.
  return { mode, files, window, source, inputTokens, codeTokens, characters: codeTokens * 6 };
}

module.exports = { readingMode, chooseReading, readingPlan, tokens, requestSize, modes };
