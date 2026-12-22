const { tr } = require("./i18n");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { spawn } = require("node:child_process");

// Use a positive list: terminals can carry API keys, alternate API endpoints,
// provider-specific settings and VS Code's own process control variables.
function cliEnvironment(client = "codex") {
  const env = { LANG: "en_US.UTF-8", TERM: "dumb" };
  for (const name of [
    "HOME", "USER", ...(client === "codex" ? ["CODEX_HOME"] : []), "TMPDIR", "TMP", "TEMP", "SystemRoot",
    "LOCALAPPDATA", "APPDATA", "USERPROFILE", "USERNAME", "SystemDrive",
  ]) {
    if (process.env[name]) env[name] = process.env[name];
  }
  const dirs = (process.env.PATH || "").split(path.delimiter).filter(path.isAbsolute);
  if (process.platform === "win32") {
    if (env.APPDATA) dirs.push(path.join(env.APPDATA, "npm"));
  } else {
    dirs.push("/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", path.join(os.homedir(), ".local/bin"), path.join(os.homedir(), ".opencode/bin"));
  }
  env.PATH = [...new Set(dirs)].join(path.delimiter);
  return env;
}

const npmBins = {
  codex: "@openai/codex/bin/codex.js",
  claude: "@anthropic-ai/claude-code/cli.js",
  gemini: "@google/gemini-cli/dist/index.js",
  opencode: "opencode-ai/bin/opencode",
};

async function resolveCli(executable, env, command = "codex") {
  let bin = executable?.trim() || command;
  if (bin.startsWith("~/")) bin = path.join(os.homedir(), bin.slice(2));
  if (process.platform === "win32") {
    // npm's .cmd shim requires a shell. Invoke its JS entrypoint directly
    // instead, so no arguments are ever interpreted by cmd.exe.
    const dirs = bin === command ? env.PATH.split(path.delimiter) : [path.dirname(bin)];
    if (bin === command || /\.cmd$/i.test(bin)) {
      for (const dir of dirs) {
        const native = path.join(dir, command + ".exe");
        const js = path.join(dir, "node_modules", npmBins[command]);
        if (bin === command && await fs.stat(native).catch(() => null)) {
          bin = native;
          break;
        }
        if (await fs.stat(js).catch(() => null)) {
          bin = js;
          break;
        }
      }
    }
    if (/\.js$/i.test(bin) || bin.endsWith(path.normalize(npmBins.opencode))) {
      env.ELECTRON_RUN_AS_NODE = "1";
      return { bin: process.execPath, prefix: [bin] };
    }
  }
  return { bin, prefix: [] };
}

function stop(child) {
  if (!child.pid) return;
  // npm may have launched a native executable as a grandchild.
  if (process.platform === "win32") {
    const kill = spawn(path.join(process.env.SystemRoot, "System32", "taskkill.exe"),
      ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    kill.on("error", () => child.kill());
    kill.on("close", code => { if (code) child.kill(); });
  } else {
    try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill(); }
  }
}

function cancelled() {
  return Object.assign(new Error(tr("cancelled")), { name: "AbortError" });
}

function run(context, args, input = "") {
  const { bin, prefix, env, cwd, signal, deadline, label = "Codex CLI" } = context;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(cancelled());
    const child = spawn(bin, [...prefix, ...args], {
      env, cwd, windowsHide: true, detached: process.platform !== "win32",
    });
    let failure;
    let output = "";
    let diagnostic = "";
    const terminate = error => {
      if (failure) return;
      failure = error;
      stop(child);
    };
    const abort = () => terminate(cancelled());
    const timeout = setTimeout(() => terminate(new Error(tr("clientTimeout", label))),
      Math.max(0, deadline - Date.now()));
    signal?.addEventListener("abort", abort, { once: true });
    child.on("error", error => {
      failure ??= new Error(error.code === "ENOENT"
        ? tr("clientMissing", label)
        : tr("clientStart", label));
    });
    child.stdout.setEncoding("utf8").on("data", chunk => {
      output += chunk;
      if (output.length > 512 * 1024) terminate(new Error(tr("tooLong", label)));
    });
    // The CLI can echo source and user instructions to stderr. Never return
    // raw diagnostics to the webview, history, telemetry or output log.
    child.stderr.setEncoding("utf8").on("data", chunk => {
      diagnostic = (diagnostic + chunk).slice(-16384);
    });
    child.stdin.on("error", error => {
      if (error.code !== "EPIPE") terminate(new Error(tr("sendFailed", label)));
    });
    child.on("close", code => {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", abort);
      if (failure) reject(failure);
      else resolve({ code, output: output.trim(), diagnostic });
    });
    child.stdin.end(input, "utf8");
  });
}

module.exports = { cliEnvironment, resolveCli, run, cancelled };
