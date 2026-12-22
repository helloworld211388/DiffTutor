// Only synthetic material from scripts/desktop.js reaches this process.
const fs = require("node:fs");
const read = file => fs.readFileSync(__dirname + "/" + file, "utf8");
const mode = read("mode");
if (process.argv.includes("login")) {
  console.log(mode === "logout" ? "Logged out" : "Logged in using ChatGPT");
  process.exit(0);
}
const prompt = fs.readFileSync(0,"utf8");
fs.appendFileSync(__dirname+"/inputs.jsonl", JSON.stringify(prompt)+"\n");
if (mode === "quota") {console.error("quota exceeded"); process.exit(1);}
if (mode === "invalid") {console.log("invalid"); process.exit(0);}
if (mode === "wait") {setTimeout(()=>{},30000); return;}
const schema = JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf("--output-schema")+1]));
const ref = { path:"calc.js", side:"after", line:2 };
const [label,rule,calculate]=prompt.includes("return Math.max(value, 5)")?
  ["最低消费为 5 元","取输入和 5 中的较大值",v=>Math.max(v,5)]:
  prompt.includes("return value * 3")?["每件单价 3 元","把输入乘以 3",v=>v*3]:
  ["加收 2 元配送费","给输入加 2",v=>v+2];
let result;
if (schema.properties.answer) {
  result = { answer:"输入 3 时得到 " + calculate(3) + "，因为要" + rule + "。", refs:[ref] };
} else if (schema.properties.stem) {
  const input=prompt.includes("total(6)")?7:prompt.includes("total(4)")?6:4;
  result = { stem:"调用 total("+input+") 会得到什么？", options:[String(input),String(calculate(input)),"0"], correct:1,
    explanation:"验证时可以把 "+input+" 代入 total，得到 " + calculate(input) + "。",feedback:[
      "你漏掉了计价规则，请看返回语句。","正确，已应用计价规则。","这个分支没有清零。"],refs:[ref] };
} else {
  result = {
    title:label, summary:"输入是 3 时，总额为 " + calculate(3) + "。请核对计算时传入的实际值。",
    concept:"显式返回值", why:"用 return 把计算结果交还给调用方。",
    takeaways:["从调用方核对传参，在断言处验证边界。"],
    tour:[
      {title:"调用入口",body:"下单时将数值传给 total。",path:"entry.js",side:"after",line:2,startLine:1,endLine:2,role:"core",syntax:{term:"箭头函数",meaning:"收到数量后，将它传给 total。"}},
      {title:"计算总额",body:rule+"，然后返回结果。", ...ref,role:"core",startLine:1,endLine:3,syntax:{term:"函数返回",meaning:"输入 3 时返回 " + calculate(3) + "。"}},
      {title:"验证结果",body:"用一个具体数值验证结果。",path:"check.js",side:"after",line:2,startLine:1,endLine:2,role:"support",syntax:{term:"断言",meaning:"用输入 3 核对返回值。"}},
    ],
  };
}
if (mode === "badref") result.tour[0].path = "../invalid.js";
if (mode === "slow") setTimeout(() => console.log(JSON.stringify(result)), 1600);
else console.log(JSON.stringify(result));
