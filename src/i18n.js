// VS Code reloads the extension host when its display language changes.
// The webview receives only a normalized locale in its document's lang attribute.
const messages = {
  en: require("../locales/en.json"),
  "zh-cn": require("../locales/zh-cn.json"),
  ja: require("../locales/ja.json"),
  ko: require("../locales/ko.json"),
};
const names = { en: "English", "zh-cn": "简体中文", ja: "日本語", ko: "한국어" };

function localeFor(tag) {
  const normalized = String(tag || "").toLowerCase().replaceAll("_", "-");
  if (/^zh(?:$|-cn$|-hans(?:-|$))/.test(normalized)) return "zh-cn";
  const primary = normalized.split("-")[0];
  return primary === "ja" || primary === "ko" ? primary : "en";
}

// Standalone tools historically use Chinese. Both entry points set their
// language before loading any modules that build lists of translated labels.
let locale = "zh-cn";
function setLanguage(tag) { locale = localeFor(tag); }
function getLanguage() { return locale; }
function outputLanguage(value) { return value?.trim() || names[locale]; }

function tr(key, ...args) {
  const entry = messages[locale][key] ?? messages.en[key];
  if (entry === undefined) return key;
  const text = Array.isArray(entry) ? entry[args[0] === 1 ? 0 : 1] : entry;
  return text.replace(/\{(\d+)\}/g, (_, i) => String(args[i]));
}

module.exports = { tr, getLanguage, setLanguage, localeFor, outputLanguage };
