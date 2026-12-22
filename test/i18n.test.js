const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const { tr, getLanguage, localeFor, setLanguage, outputLanguage } = require("../src/i18n");
const manifest = require("../package.json");

const languages = { en: "English", "zh-cn": "简体中文", ja: "日本語", ko: "한국어" };
const placeholders = text => [...text.matchAll(/\{\d+\}/g)].map(m => m[0]).sort();

test("display languages, regional variants, and user-selected output languages", () => {
  for (const [tag, expected] of Object.entries({
    "zh-CN": "zh-cn", zh: "zh-cn", "zh-Hans": "zh-cn", ja: "ja", "ja-JP": "ja",
    ko_KR: "ko", "en-GB": "en", de: "en", constructor: "en", "": "en",
  })) assert.equal(localeFor(tag), expected);
  const preference = manifest.contributes.configuration[0].properties["difftutor.outputLanguage"];
  assert.equal(preference.default, "");
  for (const [lang, name] of Object.entries(languages)) {
    setLanguage(lang);
    assert.equal(getLanguage(), lang);
    assert.equal(outputLanguage(preference.default), name);
    assert.equal(outputLanguage("  "), name);
    assert.equal(outputLanguage(" Español "), "Español");
    assert.equal(outputLanguage("简体中文"), "简体中文");
    const path = "a/{1} $&.ts";
    assert.ok(tr("location", path, 81).includes(path));
    assert.ok(tr("location", path, 81).includes("81"));
    assert.ok(tr("deleteBody", "$&{0}").includes("$&{0}"));
  }
  setLanguage("en");
  assert.equal(tr("codeLines", 1), "Code · 1 line");
  assert.equal(tr("codeLines", 2), "Code · 2 lines");
});

test("every panel and host string has a translation with matching placeholders", () => {
  const en = require("../locales/en.json");
  const used = new Set();
  for (const dir of ["src", "ui"]) {
    const root = path.resolve(__dirname, "..", dir);
    for (const file of fs.readdirSync(root).filter(f => /\.jsx?$/.test(f))) {
      const source = fs.readFileSync(path.join(root, file), "utf8");
      for (const match of source.matchAll(/\btr\(["'](\w+)["']/g)) used.add(match[1]);
    }
  }
  assert.deepEqual([...used].sort(), Object.keys(en).sort());
  for (const lang of Object.keys(languages)) {
    const bundle = require("../locales/" + lang + ".json");
    assert.deepEqual(Object.keys(bundle).sort(), Object.keys(en).sort());
    for (const [key, entry] of Object.entries(bundle)) {
      if (Array.isArray(entry)) {
        assert.equal(lang, "en", key);
        assert.equal(entry.length, 2, key);
      }
      for (const message of [entry].flat()) {
        assert.ok(message.trim(), lang + " " + key);
        assert.deepEqual(placeholders(message), placeholders([en[key]].flat()[0]), lang + " " + key);
        if (lang === "en" || lang === "ko") assert.doesNotMatch(message, /\p{Script=Han}/u);
      }
    }
  }
});

test("VS Code contributions have all four translations and agree with the panel", () => {
  const keys = [...new Set([...JSON.stringify(manifest).matchAll(/"%([\w.]+)%"/g)].map(m => m[1]))].sort();
  for (const lang of Object.keys(languages)) {
    const nls = require("../package.nls" + (lang === "en" ? "" : "." + lang) + ".json");
    assert.deepEqual(Object.keys(nls).sort(), keys);
    for (const key of keys) assert.ok(nls[key].trim());
    setLanguage(lang);
    assert.equal(nls["command.explainFile"], tr("explainFile"));
    assert.equal(nls["command.explainHunk"], "DiffTutor: " + tr("hunk"));
    assert.equal(nls["command.commit"], "DiffTutor: " + tr("explainCommit"));
    for (const mode of ["quick", "smart", "deep"]) assert.equal(nls["mode." + mode], tr(mode));
  }
});
