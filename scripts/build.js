const { buildSync } = require("esbuild");
const fs = require("node:fs");
const path = require("node:path");

const { metafile } = buildSync({
  entryPoints: ["ui/main.jsx"], outfile: "dist/main.js",
  platform: "browser", bundle: true, target: "chrome118",
  minify: true, legalComments: "eof", metafile: true,
});
// Only bundle one encoding, and load it in the extension host on first use.
const tokens = buildSync({
  entryPoints: ["gpt-tokenizer/encoding/o200k_base"], outfile: "dist/tokens.cjs",
  platform: "node", bundle: true, target: "node20", minify: true, metafile: true,
});
const deps = new Set();
for (const file of Object.keys({ ...metafile.inputs, ...tokens.metafile.inputs })) {
  const match = file.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)/);
  if (match) deps.add(match[1]);
}
const notices = [];
for (const dir of [...deps].sort()) {
  const info = JSON.parse(fs.readFileSync(path.join(dir, "package.json")));
  const name = fs.readdirSync(dir).find(n => /^licen[cs]e(\.|$)/i.test(n));
  notices.push([info.name + " " + info.version, name ?
    fs.readFileSync(path.join(dir, name), "utf8") : info.license].join("\n"));
}
fs.writeFileSync("dist/licenses.txt", notices.join("\n\n"));
