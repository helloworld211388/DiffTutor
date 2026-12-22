const { tr, getLanguage, outputLanguage } = require("./i18n");
const vscode = require("vscode");
const path = require("node:path");
const fs = require("node:fs/promises");
const { randomBytes } = require("node:crypto");
const { relativeFile } = require("./paths");
const { capture, isAllowedPath, listChangeDetails, listRelatedChanges } = require("./capture");
const { modelDisplay } = require("./models");
const { settingsFor } = require("./settings");
const { commitHash, commitHistory } = require("./versions");
const { Library, Study, sourceAt, digest } = require("./study");
const { investigate } = require("./reader");
const { readingPlan, readingMode, modes } = require("./budget");
const { surrounding, lessonBlock } = require("./evidence");
const { generate } = require("./providers");

const config = () => settingsFor(vscode);

async function buffers(root) {
  const result = Object.create(null);
  for (const doc of vscode.workspace.textDocuments) {
    if (!doc.isDirty || doc.uri.scheme !== "file") continue;
    const name = await relativeFile(root, doc.uri.fsPath, vscode.workspace.getWorkspaceFolder(doc.uri));
    if (isAllowedPath(name)) result[name] = doc.getText();
  }
  return result;
}

async function pickCommit(root) {
  const choices = await commitHistory(root).catch(() => { throw Error(tr("noCommits")); });
  return vscode.window.showQuickPick(choices, {
    placeHolder: tr("selectCommit"), matchOnDescription: true,
  });
}

const versionLabel = { WORKTREE: tr("workspace"), INDEX: tr("staged"), UNSTAGED: tr("unstaged") };

async function pickFiles(root, ref, remaining) {
  const live = ref === "WORKTREE" || ref === "UNSTAGED";
  const edits = live ? await buffers(root) : {};
  const list = await listChangeDetails(root, ref, edits);
  const relatedButton = { iconPath: new vscode.ThemeIcon("references"), tooltip: tr("alsoSelect") };
  const choices = list.filter(d => !remaining || remaining.has(d.path)).map(d => ({
    label: d.path, path: d.path,
    description: ({ A: tr("added"), D: tr("deleted"), M: tr("modified"), R: d.unchanged ? tr("onlyRename") : tr("renamedEdited") })[d.status],
    detail: d.oldPath ? tr("previousPath") + d.oldPath : undefined,
    buttons: /\.[cm]?[jt]sx?$/i.test(d.path) && !remaining && d.status !== "D" ? [relatedButton] : [],
  }));
  if (!choices.length) throw Error(ref === "WORKTREE" && !remaining
    ? tr("noFiles")
    : tr("emptySelection"));
  const picker = vscode.window.createQuickPick();
  const title = (versionLabel[ref] || tr("commitPrefix") + ref.slice(0, 8)) + " · " + tr("available", choices.length);
  picker.title = title;
  picker.canSelectMany = picker.matchOnDescription = picker.matchOnDetail = true;
  picker.placeholder = remaining && !commitHash(ref) ? tr("reread") :
    choices.some(c => c.buttons.length) ? tr("fileKeys") : tr("fileKeysSimple");
  picker.items = choices;
  let closed = false;
  try {
    return await new Promise((resolve, reject) => {
      picker.onDidHide(() => resolve());
      picker.onDidAccept(() => {
        if (!picker.busy && picker.selectedItems.length) resolve(picker.selectedItems.map(item => item.path));
      });
      picker.onDidTriggerItemButton(async ({ item }) => {
        if (picker.busy) return;
        picker.busy = true;
        try {
          const nearby = await listRelatedChanges(root, ref, [item.path], edits);
          if (closed) return;
          const selected = new Set([...picker.selectedItems.map(i => i.path), item.path, ...nearby]);
          picker.value = "";
          const group = [item, ...choices.filter(c => c.path !== item.path && selected.has(c.path))];
          picker.items = [...group, ...choices.filter(c => !selected.has(c.path))];
          picker.selectedItems = group;
          picker.activeItems = [item];
          picker.title = title + " · " + (nearby.length ? tr("nearby", nearby.length) : tr("noRelated"));
        } catch { reject(Error(tr("badRelated"))); }
        finally { if (!closed) picker.busy = false; }
      });
      picker.show();
    });
  } finally {
    closed = true;
    picker.dispose();
  }
}

function html(webview, dist) {
  const url = file => webview.asWebviewUri(vscode.Uri.joinPath(dist, file));
  const nonce = randomBytes(16).toString("hex");
  return `<!DOCTYPE html>
<html lang="${getLanguage()}"><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${url("main.css")}">
</head><body><div id="root"></div><script nonce="${nonce}" src="${url("main.js")}"></script></body></html>`;
}

// Only resolve locations already included in this lesson. If a live document
// has changed, use immutable evidence even when the same line still exists.
async function openSource({ study, panel, root, snapshots, output }, { path: name, line, side: requestedSide, step }) {
  const active = study.active;
  const source = active && isAllowedPath(name) && sourceAt(active.snapshot, name, line, requestedSide);
  if (!source) throw Error(tr("outside"));
  const { file } = source;
  const citation = Number.isSafeInteger(step) && active.lesson.tour[step];
  const block = citation && citation.path === name && citation.side === requestedSide && citation.line === line
    ? lessonBlock(active.snapshot, citation) : undefined;
  const range = surrounding(file, source.range);
  const { revision } = active.snapshot;
  const filePath = path.join(root, name);
  let doc, row = line - 1, notice = "";
  if (["WORKTREE", "UNSTAGED"].includes(revision) && file.side === "after") {
    try {
      if (await fs.realpath(filePath) === filePath) {
        const live = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
        if (digest(live.getText()) === file.hash && row < live.lineCount &&
            live.lineAt(row).text === source.snippet) doc = live;
      }
    } catch { /* Deleted, renamed, or no longer available. */ }
  }
  if (!doc) {
    const version = revision === "WORKTREE" ? tr("lessonSnapshot") : revision === "VIRTUAL" ? tr("diffSnapshot") : versionLabel[revision] || revision.slice(0, 8);
    const side = file.side === "before" ? " · " + tr("before") : "";
    const location = block && block.endLine > block.startLine
      ? tr("lineRange", block.startLine, block.endLine, line) : tr("line", line);
    notice = (revision === "WORKTREE" && !side ? tr("unavailable") : "") +
      tr("viewSource", version + side, location);
    const uri = vscode.Uri.from({
      scheme: "diff-learning", path: "/" + version + side + "/" + name,
      query: active.id + "-" + range.start + "-" + digest(range.text),
    });
    const offset = range.start - 1;
    // Preserve line numbers for partial excerpts without creating huge documents.
    const padded = offset < 50000;
    snapshots.set(uri.toString(), (padded ? "\n".repeat(offset) : "") + range.text);
    if (!padded) row -= offset;
    doc = await vscode.workspace.openTextDocument(uri);
  }
  if (study.active?.id !== active.id) return;
  const selection = block ? new vscode.Range(doc.lineAt(row + block.startLine - line).range.start,
    doc.lineAt(row + block.endLine - line).range.end) : doc.lineAt(row).range;
  const viewColumn = panel.viewType === "gitDiffExplainer.sidebar" ? vscode.ViewColumn.Active :
    panel.viewColumn === vscode.ViewColumn.One ? vscode.ViewColumn.Two : vscode.ViewColumn.One;
  const editor = await vscode.window.showTextDocument(doc, { viewColumn, selection, preview: true, preserveFocus: true });
  editor.revealRange(selection, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  const expected = block ? block.lines.join("\n") : source.snippet;
  const verified = doc.getText(editor.selection).replace(/\r\n/g,"\n") === expected;
  output.info(`source ${doc.uri.scheme} · line ${line} · verified ${verified} · rows ${selection.end.line - selection.start.line + 1}`);
  study.notice = notice;
  study.emit();
}

function createBoards(context, resolveKey, output) {
  const snapshots = new Map();
  const opened = new Map();
  const provider = vscode.workspace.registerTextDocumentContentProvider("diff-learning", {
    provideTextDocumentContent(uri) { return snapshots.get(uri.toString()); },
  });
  const close = vscode.workspace.onDidCloseTextDocument(doc => snapshots.delete(doc.uri.toString()));

  const dist = vscode.Uri.joinPath(context.extensionUri, "dist");
  const options = { enableScripts: true, localResourceRoots: [dist] };
  let side;

  async function create(root) {
    const library = new Library(context.globalStorageUri.fsPath, root);
    const skipped = await library.load();
    const repo = path.basename(root);
    const clients = new Set();
    let model = await modelDisplay(config(), context.globalState);
    const study = new Study(library, {
      publish(state) {
        const settings = config();
        const mode = readingMode(settings);
        const common = { ...state, repo, ...model,
          mode, modeTitle: modes[mode].title };
        for (const client of clients) {
          client.webview.postMessage({ type: "state", state: { ...common, side: client === side?.view } });
        }
      },
      async prepare(args) {
        const plan = await readingPlan(config());
        return capture({ ...args, root, plan,
          buffers: !args.ref || ["WORKTREE","UNSTAGED"].includes(args.ref) ? await buffers(root) : {} });
      },
      async generate(opts) {
        const settings = config();
        const plan = await readingPlan(settings);
        return investigate({ ...opts, language: outputLanguage(settings.get("outputLanguage")) }, {
          root, plan,
          buffers: () => ["WORKTREE","UNSTAGED"].includes(opts.snapshot.revision) ? buffers(root) : {},
          async generate(request) {
            const start = Date.now();
            try { return await generate(request, resolveKey, settings, context.globalState); }
            finally {
              const action = request.planning ? "plan" : opts.action;
              output.info(`model ${action} · ${Date.now() - start}ms · prompt ${request.prompt.length} chars`);
            }
          },
        });
      },
    });
    if (skipped) study.notice = tr("historySkipped", skipped);

    async function receive(msg, panel) {
      switch (msg?.type) {
        case "ready": return study.emit();
        case "workspace": return study.run("lesson", { ref: "WORKTREE" });
        case "files":
        case "commitFiles": {
          const ref = msg.type === "files" ? "WORKTREE" : (await pickCommit(root))?.ref;
          if (!ref) return;
          const paths = await pickFiles(root, ref);
          if (paths?.length) return study.run("lesson", { paths, ref });
          return;
        }
        case "more": {
          const { snapshot, id } = study.active || {};
          if (id !== msg.id || !snapshot?.coverage || snapshot.revision === "VIRTUAL") return;
          const { revision, coverage } = snapshot;
          const remaining = new Set([...coverage.omitted, ...coverage.partial]);
          const paths = await pickFiles(root, revision, remaining);
          if (paths?.length && study.active?.id === id) return study.run("lesson", { paths, ref: revision });
          return;
        }
        case "commit": {
          const item = await pickCommit(root);
          if (item) return study.run("lesson", { ref: item.ref });
          return;
        }
        case "settings": return vscode.commands.executeCommand("gitDiffExplainer.model");
        case "reading": return vscode.commands.executeCommand("gitDiffExplainer.reading");
        case "learning": return study.learning(msg);
        case "cancel": study.reset(); return study.emit();
        case "dismiss": study.notice = study.error = ""; return study.emit();
        case "retry": return study.retry?.();
        case "select": return study.select(msg.id, msg.tab, msg.targetId);
        case "delete": return study.remove(msg.id);
        case "ask": return study.run("ask", { question: msg.question });
        case "quiz": return study.run("quiz", { id: msg.id, sourceId: msg.sourceId });
        case "answer":
        case "reveal": return study.grade(msg);
        case "open": return openSource({ study, panel, root, snapshots, output }, msg);
      }
    }

    const handle = (msg, panel) => receive(msg, panel).catch(err => {
      output.warn("Board operation failed: " + (err.code || msg.type));
      study.error = err.message;
      study.retry = () => handle(msg, panel);
      study.emit();
    });
    function attach(client) {
      clients.add(client);
      const listener = client.webview.onDidReceiveMessage(msg => handle(msg, client));
      client.webview.html = html(client.webview, dist);
      return () => {
        listener?.dispose();
        clients.delete(client);
        if (!clients.size) {
          study.publish = () => {};
          study.reset();
          opened.delete(root);
        }
      };
    }
    let panel;
    function show(beside) {
      if (!panel) {
        panel = vscode.window.createWebviewPanel("gitDiffExplainer.board", tr("board") + " · " + repo,
          beside ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active, { ...options, retainContextWhenHidden: true });
        const detach = attach(panel);
        panel.onDidDispose(() => { detach(); panel = undefined; });
      } else if (!panel.active) panel.reveal(panel.viewColumn);
    }
    let refreshId = 0;
    async function refresh() {
      const id = ++refreshId;
      const next = await modelDisplay(config(), context.globalState);
      if (id !== refreshId) return;
      model = next;
      study.emit();
    }
    return { show, attach, study, handle, refresh, dispose: () => panel?.dispose() };
  }

  function get(root) {
    if (!opened.has(root)) opened.set(root, create(root).catch(err => { opened.delete(root); throw err; }));
    return opened.get(root);
  }

  return {
    async open(root, beside = false) {
      root = await fs.realpath(root);
      const board = await get(root);
      if (!beside || side?.root !== root || !side.view.visible) board.show(beside);
      return board;
    },
    async attachSide(view, chooseRoot) {
      const slot = { view };
      side = slot;
      view.webview.options = options;
      view.onDidDispose(() => {
        slot.detach?.();
        if (side === slot) side = undefined;
      });
      async function connect() {
        try {
          const root = await chooseRoot();
          if (!root) throw Error();
          slot.root = await fs.realpath(root);
          const board = await get(slot.root);
          if (side !== slot) return;
          slot.detach = board.attach(view);
          view.description = path.basename(root);
        } catch {
          if (side !== slot) return;
          const nonce = randomBytes(16).toString("hex");
          view.webview.html = `<!doctype html><html lang="${getLanguage()}"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'">
            <p>${tr("openRepo")}</p><button>${tr("readAgain")}</button>
            <script nonce="${nonce}">const api = acquireVsCodeApi();document.querySelector("button").onclick=()=>api.postMessage("retry")</script></html>`;
          const retry = view.webview.onDidReceiveMessage(() => { retry.dispose(); void connect(); });
        }
      }
      await connect();
    },
    expand() { if (side?.root) return this.open(side.root); },
    refresh() { for (const board of opened.values()) board.then(b => b.refresh()); },
    dispose() {
      provider.dispose();
      close.dispose();
      for (const board of opened.values()) board.then(b => b.dispose());
    },
  };
}

module.exports = { createBoards, buffers };
