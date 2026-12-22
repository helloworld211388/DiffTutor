const { tr } = require("./i18n");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { cliEnvironment, resolveCli, run } = require("./cli");
const { thinkingConfig } = require("./effort");

async function openCodeArgs(context, model, effort) {
  const help = await run(context, ["run", "--help"]);
  const flags = help.output + help.diagnostic;
  // Some wrappers install their own client as 'opencode'. Don't send them
  // repository content on the assumption that they implement its permissions.
  if (/codewiz run/i.test(flags)) {
    throw Error(tr("codewiz"));
  }
  if (help.code || !flags.includes("--format")) throw Error(tr("checkOpenCode"));
  const standalone = flags.includes("--standalone");
  const selection = model ? ["--model", model] : [];
  if (effort) {
    if (flags.includes("--variant")) selection.push("--variant", effort);
    else if (standalone) selection[1] += "#" + effort;
    else throw Error(tr("noEffort"));
  }
  const config = standalone
    ? { permissions: [{ action: "*", resource: "*", effect: "deny" }] }
    : { permission: { "*": "deny" }, share: "disabled", autoupdate: false };
  await fs.writeFile(path.join(context.cwd, "opencode.json"), JSON.stringify(config), { mode: 0o600 });
  if (!standalone) context.env.OPENCODE_CONFIG_CONTENT = JSON.stringify(config);
  return ["run", "--format", "json", ...selection, ...(standalone ? ["--standalone"] : []),
    ...(flags.includes("--pure") ? ["--pure"] : []), ...(flags.includes("--title") ? ["--title", "DiffTutor"] : [])];
}

async function geminiArgs(cwd, model, effort) {
  // CLI policy and settings apply only to this temporary workspace.
  const policy = path.join(cwd, "policy.toml");
  await fs.mkdir(path.join(cwd, ".gemini"));
  await fs.writeFile(path.join(cwd, ".gemini/settings.json"), JSON.stringify({
    hooksConfig: { enabled: false }, tools: { core: [] }, useWriteTodos: false,
    modelConfigs: effort ? { customOverrides: [{
      match: { model }, modelConfig: { generateContentConfig: thinkingConfig(effort) },
    }] } : undefined,
  }));
  await fs.writeFile(policy, '[[rule]]\ntoolName = "*"\ndecision = "deny"\npriority = 999\n');
  return ["-p", "JSON only.", "--output-format", "json", "--policy", policy,
    "--extensions", "none", "--allowed-mcp-server-names", "difftutor-no-mcp"];
}

function readOutput(id, output) {
  if (id === "opencode") {
    const parts = [];
    for (const line of output.split(/\r?\n/).filter(Boolean)) {
      const event = JSON.parse(line);
      if (["error", "tool_use", "tool_call"].includes(event.type) || event.error) return;
      if (event.type === "text" && typeof event.part?.text === "string") parts.push(event.part.text);
    }
    return parts.join("");
  }
  const result = JSON.parse(output);
  if (result.error || result.is_error) return;
  if (id === "gemini") return result.response;
  if (result.subtype === "success" && result.structured_output) return JSON.stringify(result.structured_output);
}

async function generateClient({ id, label, executable, model, effort, timeoutMs, prompt, signal, schema }) {
  signal?.throwIfAborted();
  const env = cliEnvironment(id);
  if (id === "opencode") {
    env.OPENCODE_DISABLE_AUTOUPDATE = "1";
    env.OPENCODE_DISABLE_CLAUDE_CODE = "1";
  }
  const cli = await resolveCli(executable, env, id);
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "diff-tutor-"));
  const context = { ...cli, cwd, env, label, signal, deadline: Date.now() + timeoutMs };
  try {
    let args;
    if (id === "claude") {
      args = ["-p", "--safe-mode", "--output-format", "json", "--json-schema", JSON.stringify(schema),
        "--no-session-persistence", "--strict-mcp-config", "--disable-slash-commands", "--tools", ""];
      if (effort) args.push("--effort", effort);
    } else if (id === "gemini") {
      args = await geminiArgs(cwd, model, effort);
      // Gemini interprets @path as a request to attach a local file.
      prompt = prompt.replaceAll("@", "\\@");
    } else if (id === "opencode") {
      args = await openCodeArgs(context, model, effort);
    } else throw Error(tr("unknownClient"));
    if (model && id !== "opencode") args.push("--model", model);
    const { code, output, diagnostic } = await run(context, args, prompt);
    if (code !== 0) {
      if (/unknown (argument|option)|unrecognized option|unexpected argument/i.test(diagnostic)) {
        throw Error(tr("updateClient", label));
      }
      throw Error(tr("clientFailed", label));
    }
    let text;
    try { text = readOutput(id, output); } catch { /* Diagnostics may contain source. */ }
    if (typeof text !== "string" || !text.trim()) throw Error(tr("badClient", label));
    return text;
  } finally {
    await fs.rm(cwd, { recursive:true, force:true, maxRetries:2 });
  }
}

module.exports = { generateClient };
