const { tr } = require("./i18n");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { cliEnvironment, resolveCli, run, cancelled } = require("./cli");

const loginMessage = tr("login");

async function generateCodex({ prompt, schema, signal, executable, timeoutMs = 120000, model, effort }) {
  if (signal?.aborted) throw cancelled();
  const env = cliEnvironment();
  const cli = await resolveCli(executable, env);
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "diff-tutor-"));
  const context = { ...cli, cwd, env, signal, deadline: Date.now() + timeoutMs };
  try {
    const status = await run(context, ["--no-daemon", "login", "status"]);
    if (status.code || !/^Logged in using ChatGPT\s*$/im.test(status.output + "\n" + status.diagnostic)) {
      throw new Error(loginMessage);
    }
    const schemaPath = path.join(cwd, "schema.json");
    await fs.writeFile(schemaPath, JSON.stringify(schema), { mode: 0o600 });
    const args = [
      "--no-daemon", "--ask-for-approval", "never", "exec", "--ignore-user-config",
      "--sandbox", "read-only", "--ephemeral", "--skip-git-repo-check", "--color", "never",
      "-c", 'model_provider="openai"', "-c", 'forced_login_method="chatgpt"',
      "-c", 'web_search="disabled"',
      "--disable", "shell_tool", "--disable", "unified_exec", "--disable", "view_image",
      "--disable", "apps", "--disable", "hooks", "--disable", "memories", "--disable", "multi_agent",
      "--output-schema", schemaPath,
    ];
    if (model?.trim()) args.push("--model", model.trim());
    if (effort) args.push("-c", "model_reasoning_effort=" + JSON.stringify(effort));
    const { code, output, diagnostic } = await run(context, [...args, "-"], prompt);
    if (code !== 0) {
      const info = (output + "\n" + diagnostic).toLowerCase();
      if (/usage.limit|quota|rate.limit|429|额度/.test(info)) {
        throw new Error(tr("codexLimit"));
      }
      if (/unauthenticated|unauthorized|401|not logged in|token.expired/.test(info)) throw new Error(loginMessage);
      if (/unexpected argument|unknown feature|unrecognized subcommand/.test(info)) {
        throw new Error(tr("updateCodex"));
      }
      throw new Error(tr("codexFailed"));
    }
    if (!output) throw new Error(tr("codexEmpty"));
    return output;
  } finally {
    await fs.rm(cwd, { recursive: true, force: true, maxRetries: 2 });
  }
}

module.exports = { generateCodex };
