const { tr } = require("./i18n");
const { promisify } = require("node:util");
const execFile = promisify(require("node:child_process").execFile);

async function git(root, ...args) {
  const { stdout } = await execFile("git",
    ["--no-optional-locks", "--literal-pathspecs", "-c", "core.fsmonitor=false", ...args],
    { cwd: root, encoding: "utf8", maxBuffer: 4 * 1024 * 1024, timeout: 15000,
      env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" } });
  return stdout.trimEnd();
}

function gitRef(uri) {
  if (uri?.scheme !== "git") return;
  try {
    const { ref } = JSON.parse(uri.query);
    if (typeof ref === "string") return ref;
  } catch { /* Fall back to explicit version selection. */ }
}

function commitHash(ref) {
  return typeof ref === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(ref);
}

function comparisonLabel(ref, base, merge) {
  const target = ref.slice(0,8);
  if (!base) return tr("first") + target;
  return base.slice(0,8) + " → " + target + (merge ? tr("merge") : "");
}

async function commitHistory(root, name) {
  const log = await git(root, "log", "--date=short", "--format=%H%x09%P%x09%ad%x09%s",
    ...(name ? ["-100", "--first-parent", "--", name] : ["-150"]));
  return log.split("\n").filter(Boolean).map(row => {
    const [ref, parents, date, ...parts] = row.split("\t");
    const [base, second] = parents.split(" ");
    return { ref, label: parts.join(" ") || ref.slice(0,8), description: comparisonLabel(ref,base,second) + " · " + date };
  });
}

// A deleted file opens as its *parent's* single git document. That exact URI
// can also represent a file added by the parent. Never assume which was clicked.
async function historicalOptions(root, name, ref) {
  if (!commitHash(ref)) return [];
  const choices = [];
  const log = await git(root, "log", "--all", "HEAD", "-1200", "--format=%H%x09%P%x09%s");
  for (const row of log.split("\n")) {
    const [child, parents, ...subject] = row.split("\t");
    if (parents?.split(" ")[0] !== ref) continue;
    const removed = await git(root, "diff", "--no-ext-diff", "--no-textconv", "--no-renames",
      "--diff-filter=D", "--name-only", ref, child, "--", name);
    if (removed) choices.push({ref: child, label: subject.join(" "), description: tr("moved") + comparisonLabel(child,ref,parents.includes(" "))});
  }
  const logEntry = await git(root, "log", "-1", "--first-parent", "--format=%H%x09%P%x09%s", ref, "--", name);
  const [commit, parents, ...subject] = logEntry.split("\t");
  if (commit === ref) choices.push({ref, label: subject.join(" "), description: tr("revision") + comparisonLabel(ref, ...parents.split(" "))});
  return choices;
}

module.exports = { comparisonLabel, commitHistory, historicalOptions, gitRef, commitHash };
