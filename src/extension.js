const vscode = require("vscode");
const { tr, setLanguage } = require("./i18n");
setLanguage(vscode.env.language);
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs/promises");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { createAddedFileDiff, parseUnifiedDiff, hunkLine } = require("./diff");
const { isAllowedPath, listChangeDetails } = require("./capture");
const { gitRef, commitHash, commitHistory, historicalOptions } = require("./versions");
const { chooseModel } = require("./models");
const { chooseReading } = require("./budget");
const { settingsFor, namespace, migrateSettings } = require("./settings");
const { relativeFile } = require("./paths");
const { digest } = require("./study");
const { createBoards, buffers } = require("./panel");
const execFileAsync = promisify(execFile);
const { resolveApiKey, manageKey } = require("./credentials");

class GitDiffCodeLensProvider {
  constructor(output) {
    this.output = output;
    this.changeEmitter = new vscode.EventEmitter();
    this.onDidChangeCodeLenses = this.changeEmitter.event;
  }

  refresh() {
    this.changeEmitter.fire();
  }

  async provideCodeLenses(document) {
    const diffTab = findModifiedDiffTab(document.uri);
    if (!["file", "git", "gitlens"].includes(document.uri.scheme)) return [];

    const version = document.version;
    const config = settingsFor(vscode);
    if (config.get("showOnlyInDiffEditor", false) && !diffTab) {
      this.output.appendLine("[skip] showOnlyInDiffEditor is enabled and this is not a modified diff document");
      return [];
    }

    const fileUri = underlyingFileUri(document.uri);
    const workspaceFolder = vscode.workspace.getWorkspaceFolder(fileUri);
    if (!workspaceFolder) {
      return [];
    }

    let repoRoot;
    let diffText;
    try {
      repoRoot = await findRepoRoot(workspaceFolder.uri.fsPath);
      const relativePath = await relativeFile(repoRoot, fileUri.fsPath, workspaceFolder);
      if (!isAllowedPath(relativePath) || document.getText().length > 2 * 1024 * 1024) {
        return [];
      }
      if (!diffTab && document.uri.scheme !== "file") {
        // Additions and deletions in Git history often have only one side.
        const single = vscode.window.tabGroups.all.some(group => group.tabs.some(tab =>
          tab.input?.uri?.toString() === document.uri.toString()));
        return single ? [fileLens(document)] : [];
      }
      diffText = diffTab
        ? await diffBetweenDocuments(diffTab.input.original, document)
        : await workingTreeDiff(repoRoot, relativePath, document.getText());
      if (version !== document.version) return [];
      const hunks = parseUnifiedDiff(diffText);
      if (!hunks.length && diffTab && underlyingFileUri(diffTab.input.original).fsPath !== fileUri.fsPath) {
        return [fileLens(document)];
      }
      const hash = digest(document.getText());
      this.output.appendLine(
        `[result] source=${diffTab ? "diff-editor" : "working-tree"} diffChars=${diffText.length} hunks=${hunks.length}`,
      );
      return hunks.map((hunk) => createHunkCodeLens(document, hash, relativePath, hunk));
    } catch (error) {
      this.output.appendLine(`[skip] Git unavailable or document too large (${error.code || "diff"})`);
      return [];
    }
  }

  dispose() {
    this.changeEmitter.dispose();
  }
}

function fileLens(document) {
  return new vscode.CodeLens(new vscode.Range(0, 0, 0, 0), {
    title: "$(book) " + tr("explainFile"), command: "gitDiffExplainer.explainFile",
    tooltip: tr("explainFileTip"), arguments: [document.uri],
  });
}

function createHunkCodeLens(document, hash, relativePath, hunk) {
  const line = hunkLine(hunk, document.lineCount);
  const range = new vscode.Range(line, 0, line, 0);
  return new vscode.CodeLens(range, {
    title: "$(sparkle) " + tr("hunk"),
    tooltip: tr("hunkTip"),
    command: "gitDiffExplainer.explainHunk",
    arguments: [
      {
        uri: document.uri.toString(),
        filePath: relativePath,
        hash,
        hunk,
      },
    ],
  });
}

async function findRepoRoot(cwd) {
  const { stdout } = await execFileAsync("git", ["rev-parse", "--show-toplevel"], {
    cwd,
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
  });
  return stdout.trim();
}

async function workingTreeDiff(repoRoot, relativePath, documentText) {
  const { stdout: status } = await execFileAsync(
    "git",
    ["--no-optional-locks", "--literal-pathspecs", "status", "--ignored", "--porcelain=v1", "--untracked-files=all", "--", relativePath],
    { cwd: repoRoot, encoding: "utf8", maxBuffer: 1024 * 1024 },
  );

  if (status.startsWith("!! ")) return "";
  if (status.startsWith("?? ")) {
    return createAddedFileDiff(documentText);
  }

  try {
    const { stdout: headText } = await execFileAsync(
      "git",
      ["show", `HEAD:${relativePath}`],
      { cwd: repoRoot, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
    );
    return diffText(headText, documentText);
  } catch (error) {
    if (error.code === 128 && /^[AR]/.test(status)) {
      const files = await listChangeDetails(repoRoot, "WORKTREE");
      const item = files.find(row => row.path === relativePath);
      if (item?.oldPath) {
        const { stdout: original } = await execFileAsync("git", ["show", "HEAD:" + item.oldPath],
          { cwd: repoRoot, encoding: "utf8", maxBuffer: 2 * 1024 * 1024 });
        return diffText(original, documentText);
      }
      if (item?.status === "A") return createAddedFileDiff(documentText);
      return "";
    }
    throw error;
  }
}

async function diagnoseCurrentFile(provider, output) {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    vscode.window.showWarningMessage(tr("noEditor"));
    return;
  }

  output.show(true);
  output.appendLine("--- manual diagnosis ---");
  const lenses = await provider.provideCodeLenses(editor.document);
  let aggregateCount = "unknown";
  try {
    const aggregateLenses = await vscode.commands.executeCommand(
      "vscode.executeCodeLensProvider",
      editor.document.uri,
    );
    aggregateCount = Array.isArray(aggregateLenses) ? String(aggregateLenses.length) : "0";
  } catch (error) {
    output.appendLine(`[diagnose error] vscode.executeCodeLensProvider: ${error?.stack ?? error}`);
  }
  const message = tr("diagnosis", lenses.length, aggregateCount, editor.document.uri.toString());
  output.appendLine(message);
  vscode.window.showInformationMessage(message);
}

function findModifiedDiffTab(uri) {
  if (!vscode.window.tabGroups || !vscode.TabInputTextDiff) {
    return undefined;
  }

  for (const group of vscode.window.tabGroups.all) {
    for (const tab of [group.activeTab, ...group.tabs].filter(Boolean)) {
      if (
        tab.input instanceof vscode.TabInputTextDiff &&
        tab.input.modified?.toString() === uri.toString()
      ) {
        return tab;
      }
    }
  }
  return undefined;
}

function underlyingFileUri(uri) {
  if (uri.scheme === "file") {
    return uri;
  }

  try {
    const query = JSON.parse(uri.query);
    if (typeof query.path === "string") {
      return vscode.Uri.file(query.path);
    }
  } catch {
    // Git-backed virtual document providers commonly keep the absolute file
    // path in uri.path and encode only revision metadata elsewhere.
  }
  return vscode.Uri.file(uri.path || uri.fsPath);
}

async function diffBetweenDocuments(originalUri, modifiedDocument) {
  let originalText = "";
  try {
    const originalDocument = await vscode.workspace.openTextDocument(originalUri);
    originalText = originalDocument.getText();
  } catch { return ""; } // Unreadable originals must not look like whole-file additions.

  return diffText(originalText, modifiedDocument.getText());
}

async function diffText(originalText, modifiedText) {
  if (originalText === modifiedText) {
    return "";
  }

  const tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "git-diff-explainer-"));
  const originalPath = path.join(tempDirectory, "original");
  const modifiedPath = path.join(tempDirectory, "modified");

  try {
    await Promise.all([
      fs.writeFile(originalPath, originalText, "utf8"),
      fs.writeFile(modifiedPath, modifiedText, "utf8"),
    ]);
    try {
      const { stdout } = await execFileAsync(
        "git",
        ["diff", "--no-index", "--no-ext-diff", "--unified=3", "--", originalPath, modifiedPath],
        { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 },
      );
      return stdout;
    } catch (error) {
      // git diff --no-index exits with 1 when differences are found.
      if (error.code === 1 && typeof error.stdout === "string") {
        return error.stdout;
      }
      throw error;
    }
  } finally {
    await fs.rm(tempDirectory, { recursive: true, force: true });
  }
}

async function chooseRoot(source) {
  const uri = source?.rootUri || source?.resourceUri || vscode.window.activeTextEditor?.document.uri;
  const folder = uri && vscode.workspace.getWorkspaceFolder(underlyingFileUri(uri));
  const folders = vscode.workspace.workspaceFolders;
  if (!folders?.length) throw Error(tr("openGit"));
  const picked = folder || (folders.length === 1 ? folders[0] : await vscode.window.showWorkspaceFolderPick());
  if (!picked) return;
  return findRepoRoot(picked.uri.fsPath).catch(() => {
    throw Error(tr("outsideGit"));
  });
}

async function explainFile(boards, source, explicit) {
  const uri = source?.resourceUri || (source?.scheme ? source : vscode.window.activeTextEditor?.document.uri);
  if (!uri || !["file", "git", "gitlens"].includes(uri.scheme)) throw Error(tr("openFile"));
  const current = vscode.window.tabGroups.activeTabGroup?.activeTab?.input;
  const diff = !explicit && current instanceof vscode.TabInputTextDiff &&
    [current.original, current.modified].some(u => u.toString() === uri.toString()) ? current : undefined;
  const document = diff?.modified ?? uri;
  const file = underlyingFileUri(document);
  const folder = vscode.workspace.getWorkspaceFolder(file);
  if (!folder) throw Error(tr("openProject"));
  const root = await findRepoRoot(folder.uri.fsPath);
  const name = await relativeFile(root, file.fsPath, folder);
  if (!isAllowedPath(name)) throw Error(tr("protected"));
  let ref = explicit;
  const original = gitRef(diff?.original);
  const revision = gitRef(document);
  const filePick = async choices => {
    if (!choices.length) throw Error(tr("noChange"));
    return (await vscode.window.showQuickPick(choices, {
      title: tr("selectDiff") + path.basename(name), matchOnDescription: true,
      placeHolder: tr("selectCommit"),
    }))?.ref;
  };
  if (!ref && commitHash(revision)) {
    if (diff) {
      const { stdout } = await execFileAsync("git", ["rev-list", "--parents", "-1", revision], { cwd: root });
      if (stdout.trim().split(" ")[1] !== original) throw Error(tr("manyRevs"));
      ref = revision;
    } else {
      const choices = await historicalOptions(root, name, revision);
      ref = choices.length === 1 ? choices[0].ref : await filePick(choices.length ? choices : await commitHistory(root, name));
    }
  } else if (!ref && document.scheme === "git" && ["", "~", "HEAD"].includes(revision)) {
    // A staged deletion is a single HEAD document. An unstaged deletion
    // can appear as a single index document or as the fallback HEAD blob.
    const candidates = [];
    for (const version of ["INDEX", "UNSTAGED"]) {
      const details = await listChangeDetails(root, version);
      const change = details.find(d => d.path === name || d.oldPath === name);
      if (change && (!diff || version === "INDEX")) {
        candidates.push({ ref: version, label: version === "INDEX" ? tr("staged") : tr("unstaged"), description: name });
      }
    }
    ref = candidates.length === 1 ? candidates[0].ref : await filePick(candidates.length ? candidates : await commitHistory(root, name));
  } else if (!ref && document.scheme === "file") {
    if (diff && !["", "~", "HEAD"].includes(original)) throw Error(tr("compareHint"));
    const version = diff && original !== "HEAD" ? "UNSTAGED" : "WORKTREE";
    const details = await listChangeDetails(root, version, await buffers(root));
    ref = details.some(d => d.path === name || d.oldPath === name) ? version : await filePick(await commitHistory(root, name));
  } else if (!ref) {
    ref = await filePick(await commitHistory(root, name));
  }
  if (ref) {
    const board = await boards.open(root, true);
    await board.study.run("lesson", { paths: [name], ref });
  }
}

async function openHunk(boards, arg) {
  const doc = vscode.workspace.textDocuments.find(d => d.uri.toString() === arg?.uri);
  if (!doc || !arg.hunk?.diff || digest(doc.getText()) !== arg.hash) {
    throw Error(tr("changed"));
  }
  const file = underlyingFileUri(doc.uri);
  const folder = vscode.workspace.getWorkspaceFolder(file);
  if (!folder || !["file", "git", "gitlens"].includes(doc.uri.scheme)) return;
  const root = await findRepoRoot(folder.uri.fsPath);
  const filePath = await relativeFile(root, file.fsPath, folder);
  if (!isAllowedPath(filePath) || filePath !== arg.filePath) return;
  const tab = findModifiedDiffTab(doc.uri);
  const text = doc.getText();
  const historical = doc.uri.scheme !== "file";
  let originalText;
  if (tab) {
    try { originalText = (await vscode.workspace.openTextDocument(tab.input.original)).getText(); }
    catch { throw Error(tr("noOriginal")); }
  }
  const board = await boards.open(root, true);
  await board.study.run("lesson", {
    hunk: { filePath, text, originalText, diff: arg.hunk.diff, historical },
  });
}

async function activate(context) {
  await migrateSettings(vscode, context);
  const output = vscode.window.createOutputChannel("DiffTutor", { log: true });
  const provider = new GitDiffCodeLensProvider(output);
  const boards = createBoards(context, service => resolveApiKey(vscode, context, service), output);
  const register = (name, fn) => vscode.commands.registerCommand("gitDiffExplainer." + name, async arg => {
    try { await fn(arg); }
    catch (err) { vscode.window.showErrorMessage(err.message); }
  });

  context.subscriptions.push(
    output, provider, boards,
    vscode.languages.registerCodeLensProvider([{ scheme: "file" }, { scheme: "git" }, { scheme: "gitlens" }], provider),
    ...["open", "workspace", "files", "commit", "commitFiles"].map(name => register(name, async source => {
      const root = await chooseRoot(source);
      if (!root) return;
      const board = await boards.open(root);
      if (name !== "open") await board.handle({ type: name });
    })),
    register("explainHunk", arg => openHunk(boards, arg)),
    register("explainFile", source => explainFile(boards, source)),
    register("explainWorking", source => explainFile(boards, source, "UNSTAGED")),
    register("explainStaged", source => explainFile(boards, source, "INDEX")),
    register("model", async () => { await chooseModel(vscode, context); boards.refresh(); }),
    register("reading", () => chooseReading(vscode)),
    register("side", () => vscode.commands.executeCommand("gitDiffExplainer.sidebar.focus")),
    register("expand", () => boards.expand()),
    register("setApiKey", () => manageKey(vscode, context, "set")),
    register("clearApiKey", () => manageKey(vscode, context, "clear")),
    register("refresh", () => provider.refresh()),
    register("diagnoseCurrentFile", () => diagnoseCurrentFile(provider, output)),
    vscode.workspace.onDidSaveTextDocument(() => provider.refresh()),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration(namespace)) {
        provider.refresh();
        boards.refresh();
      }
    }),
    vscode.window.onDidChangeActiveTextEditor(() => provider.refresh()),
    vscode.window.tabGroups.onDidChangeTabs(() => provider.refresh()),
  );
  if (vscode.window.registerWebviewViewProvider) {
    context.subscriptions.push(vscode.window.registerWebviewViewProvider("gitDiffExplainer.sidebar", {
      resolveWebviewView: view => boards.attachSide(view, chooseRoot),
    }, { webviewOptions: { retainContextWhenHidden: true } }));
  }
}

module.exports = { activate };
