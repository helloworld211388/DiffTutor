const assert=require("node:assert/strict");
const {execFileSync}=require("node:child_process");
const {createHash}=require("node:crypto");
const path=require("node:path");
const fs=require("node:fs");
const {vsix}=require("./vscode");
const out=process.argv[2];
const archive=fs.readFileSync(vsix);
const sha256=createHash("sha256").update(archive).digest("hex");
const members=execFileSync("unzip",["-Z1",vsix],{encoding:"utf8"}).trimEnd().split("\n");
const unexpected=[];
for(const member of members){
  const data=execFileSync("unzip",["-p",vsix,member.replace("[","\\[")],{maxBuffer:8*1024*1024});
  if (/\/Users\/|NEVER_SEND|SKIP_ME_|sk-(?:proj-)?[a-zA-Z0-9_-]{20,}|SHA256SUMS|answers\.txt/.test(data)||
    /(?:test|scripts|node_modules|history-v\d+)\/|\.env/.test(member))unexpected.push(member);
  if(/^extension\/((src|dist|locales)\/|package\.nls.*\.json$)/.test(member)){
    assert(data.equals(fs.readFileSync(member.slice(10))),member);
  }
}
fs.writeFileSync(path.join(out,"archive.json"),JSON.stringify({sha256,members,unexpected},null,2));
assert.deepEqual(unexpected,[]);
console.log("Package",sha256,members.length,"files verified");
