const { tr } = require("./i18n");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

const { safeText } = require("./capture");
const { sourceAt, lessonBlock, stepLocation } = require("./evidence");
const { mergeReads } = require("./reader");

const { aggregate, digest, practiceTarget, preview, readable, summarize, topicOf } = require("./learning");
const recordName = /^[a-f0-9-]{36}\.json$/;
const hashName = /^[a-f0-9]{64}$/;

class Deleted extends Error {}

// Each VS Code window has its own extension host. Claim the record only for
// the disk transaction, never while waiting for a model. Clean up a crashed
// host's unique marker only, so two contenders can't remove a new owner's lock.
async function lockRecord(file) {
  const dir = file + ".lock";
  const marker = path.join(dir, process.pid + "-" + randomUUID());
  try {
    await fs.mkdir(dir, { mode: 0o700 });
  } catch (err) {
    if (err.code !== "EEXIST") throw err;
    try {
      const [owner] = await fs.readdir(dir);
      if (owner) {
        const pid = Number(owner.split("-")[0]);
        if (!Number.isSafeInteger(pid) || pid <= 0) throw err;
        try { process.kill(pid, 0); throw err; }
        catch (check) { if (check.code !== "ESRCH") throw check; }
        await fs.unlink(path.join(dir, owner));
      } else if (Date.now() - (await fs.stat(dir)).mtimeMs < 30000) throw err;
      await fs.rmdir(dir);
      await fs.mkdir(dir, { mode: 0o700 });
    } catch {
      throw Error(tr("locked"));
    }
  }
  await fs.writeFile(marker, "", { flag: "wx", mode: 0o600 });
  return async () => {
    await fs.unlink(marker);
    await fs.rmdir(dir);
  };
}

// One atomic file per lesson keeps a damaged or interrupted write local to one record.
class Library {
  constructor(storage, root) {
    this.project = digest(root);
    this.repo = path.basename(root);
    this.dir = path.join(storage, "history-v2", this.project);
    this.preferenceFile = path.join(storage, "preferences-v1.json");
    this.preferences = {};
    this.records = new Map();
  }

  async load() {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    const names = (await fs.readdir(this.dir)).filter(n => recordName.test(n));
    let skipped = 0;
    await this.refreshPreferences();
    for (let i = 0; i < names.length; i += 16) {
      await Promise.all(names.slice(i, i + 16).map(async name => {
        try {
          const record = await this.read(name);
          this.records.set(record.id, record);
        } catch { skipped++; }
      }));
    }
    return skipped;
  }

  async refreshPreferences() {
    try { this.preferences = await this.readPreferences(); }
    catch { /* Damaged preferences must not make local history unreadable. */ }
  }

  async readPreferences() {
    try {
      const raw = JSON.parse(await fs.readFile(this.preferenceFile, "utf8"));
      return Object.fromEntries(Object.entries(raw)
        .filter(([k, v]) => hashName.test(k) && ["less", "known"].includes(v)));
    } catch (err) {
      if (err.code === "ENOENT") return {};
      throw Error(tr("preferenceError"));
    }
  }

  async setPreference(key, value) {
    if (!hashName.test(key) || !["known", "less", "reset"].includes(value)) return;
    const file = this.preferenceFile;
    const temp = file + "." + randomUUID();
    const unlock = await lockRecord(file);
    try {
      // Merge concurrent changes from other windows without copying lessons.
      const next = await this.readPreferences();
      if (value === "reset") delete next[key];
      else next[key] = value;
      await fs.writeFile(temp, JSON.stringify(next), { mode: 0o600, flag: "wx" });
      await fs.rename(temp, file);
      this.preferences = next;
    } finally {
      await fs.rm(temp, { force: true }).catch(() => {});
      await unlock();
    }
  }

  async read(name, dir = this.dir) {
    const record = JSON.parse(await fs.readFile(path.join(dir, name), "utf8"));
    if (!readable(record) || name !== record.id + ".json") {
      throw new Error("invalid lesson");
    }
    return record;
  }

  // Never put another project's data in the map used for follow-up requests.
  // Only build this ephemeral index on explicit user request.
  async otherProjects() {
    const base = path.dirname(this.dir);
    const foreign = [];
    let skipped = 0;
    for (const directory of await fs.readdir(base, { withFileTypes: true })) {
      const project = directory.name;
      if (!directory.isDirectory() || !hashName.test(project) || project === this.project) continue;
      const dir = path.join(base, project);
      let entries;
      try { entries = await fs.readdir(dir, { withFileTypes: true }); }
      catch { skipped++; continue; }
      for (const entry of entries) {
        if (!entry.isFile() || !recordName.test(entry.name)) continue;
        try { foreign.push(summarize(await this.read(entry.name, dir), project)); }
        catch { skipped++; }
      }
    }
    return { foreign, skipped };
  }

  async preview(item) {
    const dir = path.join(path.dirname(this.dir), item.project);
    const name = item.id + ".json";
    if (!hashName.test(item.project) || !recordName.test(name) ||
        !(await fs.lstat(dir)).isDirectory() || !(await fs.lstat(path.join(dir, name))).isFile()) {
      throw Error(tr("invalid"));
    }
    return preview(await this.read(name, dir));
  }

  async check(id) {
    let disk;
    try { disk = await this.read(id + ".json"); }
    catch (err) {
      if (err.code !== "ENOENT") throw Error(tr("cannotRead"));
      if (!this.records.has(id)) return;
      this.records.delete(id);
      throw new Deleted(tr("removed"));
    }
    if (JSON.stringify(disk) !== JSON.stringify(this.records.get(id))) {
      this.records.set(id, disk);
      throw Error(tr("conflict"));
    }
  }

  get ordered() {
    return [...this.records.values()].sort((a, b) => b.createdAt - a.createdAt);
  }

  async put(record) {
    const file = path.join(this.dir, record.id + ".json");
    const temp = file + "." + randomUUID();
    const unlock = await lockRecord(file);
    try {
      await this.check(record.id);
      await fs.writeFile(temp, JSON.stringify(record), { mode: 0o600, flag: "wx" });
      await fs.rename(temp, file);
      this.records.set(record.id, record);
    } finally {
      await fs.rm(temp, { force: true }).catch(() => {});
      await unlock();
    }
  }

  async remove(id) {
    if (!this.records.has(id)) return;
    const file = path.join(this.dir, id + ".json");
    const unlock = await lockRecord(file);
    try {
      await this.check(id);
      await fs.rm(file);
      this.records.delete(id);
    } finally {
      await unlock();
    }
  }
}

function visibleRecord(record, preferences, dismissed) {
  if (!record) return null;
  const { id, createdAt, lesson, messages, quizzes, snapshot } = record;
  const { label, revision, stats, truncated, characters, coverage } = snapshot;
  return {
    id, createdAt, label, revision, stats, truncated, characters, messages, coverage,
    reading: snapshot.reading, localOnly: !!snapshot.localLesson, preference: preferences[topicOf(record)?.key],
    dismissed: dismissed.has(id + ":-1"),
    lesson: { ...lesson, tour: lesson.tour.map((step, i) => ({
      ...step, preference: preferences[topicOf(record, i)?.key],
      dismissed: dismissed.has(id + ":" + i),
      ...lessonBlock(snapshot, step),
    })) },
    quizzes: quizzes.map(q => {
      if (q.attempts.length || q.revealed) return q;
      const { id, sourceId, stem, options, attempts, revealed } = q;
      return { id, sourceId, stem, options, attempts, revealed };
    }),
  };
}

class Study {
  constructor(library, { publish, prepare, generate }) {
    this.library = library;
    this.publish = publish;
    this.prepare = prepare;
    this.generate = generate;
    this.id = library.ordered[0]?.id || "";
    this.tab = "lesson";
    this.targetId = "";
    this.error = "";
    this.notice = "";
    this.writes = Promise.resolve();
    this.catalog = null;
    this.dismissed = new Set();
  }

  get active() { return this.library.records.get(this.id); }

  state() {
    const { project, repo, preferences, ordered } = this.library;
    const items = ordered.map(r => summarize(r, project, repo));
    const foreign = this.catalog?.foreign || [];
    return {
      active: visibleRecord(this.active, preferences, this.dismissed), items,
      learning: { all:!!this.catalog, project, ...this.catalog, foreign,
        topics:aggregate([...items, ...foreign], preferences) },
      busy: this.pending?.action || null, progress: this.pending?.progress,
      asking: this.pending?.asking,
      tab: this.tab, targetId: this.targetId, error: this.error, notice: this.notice,
    };
  }

  emit() { this.publish(this.state()); }

  async learning({action, id, project, step = -1, value, key}) {
    if (action === "local") {
      this.catalog = null;
    } else if (action === "all") {
      const query = this.catalog = { loading:true };
      this.emit();
      try {
        const result = await this.library.otherProjects();
        await this.write(() => this.library.refreshPreferences());
        if (query !== this.catalog) return;
        this.catalog = result;
      } catch {
        if (query !== this.catalog) return;
        this.catalog = { warning:tr("otherError") };
      }
    } else if (action === "preview") {
      const catalog = this.catalog;
      const item = catalog?.foreign?.find(x => x.project === project && x.id === id);
      if (!item) return;
      const request = catalog.preview = { id, project, loading:true };
      this.emit();
      try {
        const detail = await this.library.preview(item);
        if (catalog.preview !== request) return;
        catalog.preview = { ...detail, project, repo:item.repo };
      } catch {
        if (catalog.preview !== request) return;
        catalog.preview = { warning:tr("reloadHistory") };
      }
    } else if (action === "closePreview" && this.catalog) {
      delete this.catalog.preview;
    } else if (action === "reset" && this.state().learning.topics.some(t => t.key === key)) {
      await this.write(() => this.library.setPreference(key, "reset"));
    } else {
      const topic = topicOf(this.active, step);
      if (this.id !== id || !topic) return;
      if (action === "dismiss") {
        this.dismissed.add(id + ":" + step);
      } else if (action === "preference") {
        this.dismissed.delete(id + ":" + step);
        await this.write(() => this.library.setPreference(topic.key, value));
      } else if (action === "example") {
        const source = this.active.lesson.tour[step];
        const where = source ? stepLocation(source) : tr("change");
        return this.run("ask", { id, topic:topic.key,
          question:tr("examplePrompt", where, topic.term) });
      } else if (action === "quiz") {
        return this.run("quiz", { id, sourceId:step >= 0 ? "syntax:" + step : undefined });
      }
    }
    this.emit();
  }

  write(fn) {
    const op = this.writes.then(fn);
    this.writes = op.catch(() => {});
    return op;
  }

  reset() {
    this.pending?.controller.abort();
    this.pending = null;
    this.retry = null;
    this.error = this.notice = "";
  }

  select(id, tab = "lesson", targetId = "") {
    if (!this.library.records.has(id)) return;
    if (id !== this.id) this.reset();
    this.id = id;
    this.tab = !this.active.snapshot.localLesson && ["lesson", "ask", "quiz"].includes(tab) ? tab : "lesson";
    this.targetId = targetId;
    this.emit();
  }

  async remove(id) {
    if (this.id === id) this.reset();
    await this.write(() => this.library.remove(id));
    if (this.id === id) {
      this.id = this.library.ordered[0]?.id || "";
      this.tab = "lesson";
      this.targetId = "";
    }
    this.emit();
  }

  async grade({type, quizId, index, attempt = 0}) {
    const id = this.id;
    await this.write(async () => {
      const record = this.library.records.get(id);
      const quiz = record?.quizzes.find(q => q.id === quizId);
      if (!quiz || (quiz.revealed && type === "reveal") || quiz.attempts.length !== attempt ||
          quiz.attempts.includes(quiz.correct)) return;
      const next = { ...quiz };
      if (type === "reveal" && !attempt) next.revealed = true;
      else if (type === "answer" && Number.isInteger(index) && index >= 0 && index < quiz.options.length) {
        next.attempts = [...quiz.attempts, index];
      } else return;
      await this.library.put({...record, quizzes: record.quizzes.map(q => q === quiz ? next : q)});
    });
    this.emit();
  }

  async run(action, args = {}) {
    const id = args.id || this.id;
    const record = this.library.records.get(id);
    const question = args.question?.trim();
    if (action !== "lesson" && (!record || record.snapshot.localLesson)) return;
    if (action === "ask" && (!question || question.length > 4000)) {
      throw new Error(tr("questionLength"));
    }
    if (action === "ask" && !safeText(question)) throw Error(tr("secret"));
    const source = record?.messages.find(m => m.id === args.sourceId)
      || (action === "quiz" && practiceTarget(record, args.sourceId));
    if (args.sourceId && !source) return;
    const key = JSON.stringify([id, action, question, args.sourceId, args.ref, args.paths,
      args.hunk?.filePath, args.hunk?.diff]);
    if (this.pending?.key === key) return;
    this.reset();
    this.id = id;
    this.tab = action;
    this.targetId = "";
    const controller = new AbortController();
    const job = { action, key, controller };
    // Both views can show the question immediately. Only a validated answer
    // creates a message in the library, history sidebar and future prompts.
    if (action === "ask") job.asking = { question, startedAt: Date.now() };
    const workspace = action === "lesson" && args.ref === "WORKTREE" && !args.paths && !args.hunk;
    if (workspace) job.progress = tr("readingWork");
    this.pending = job;
    this.emit();
    try {
      if (action !== "lesson") await this.write(() => this.library.check(id));
      let snapshot = action === "lesson" ? await this.prepare({ ...args, signal: controller.signal }) : record.snapshot;
      let reading;
      if (this.pending !== job) return;
      const status = workspace ? tr("explainingWork", snapshot.stats.files) : "";
      const progress = text => {
        const next = text || status;
        if (this.pending !== job || next === (job.progress || "")) return;
        job.progress = next;
        this.emit();
      };
      if (workspace && !snapshot.localLesson) progress(status);
      const result = (action === "lesson" && snapshot.localLesson) || await this.generate({
        action, snapshot, question, sourceQuestion: source?.question, signal: controller.signal,
        progress,
        remember(info, additions) {
          reading = info;
          if (additions.length) snapshot = { ...snapshot, supplements: mergeReads(snapshot.supplements, additions) };
        },
        lesson: action === "lesson" ? undefined : record.lesson,
        // Later answers must not change which question is being practised.
        // Only recent question text and stems are used to avoid reusing examples.
        otherQuestions: action === "quiz" ? record.messages.slice(-4)
          .filter(m => m !== source).map(m => m.question.slice(0, 400)) : undefined,
        previousExercises: action === "quiz" ? record.quizzes.slice(-3)
          .map(q => q.stem.slice(0, 600)) : undefined,
        messages: action === "lesson" ? [] : source
          ? record.messages.slice(0, record.messages.indexOf(source) + 1) : record.messages,
      });
      await this.write(async () => {
        if (this.pending !== job) return;
        const uid = randomUUID();
        const current = this.library.records.get(id);
        let next;
        if (action === "lesson") {
          await this.library.refreshPreferences();
          if (this.pending !== job) return;
          if (reading) snapshot = { ...snapshot, reading: { ...snapshot.reading, ...reading } };
          next = { id: uid, repo: this.library.repo, createdAt: Date.now(), snapshot, lesson: result, messages: [], quizzes: [] };
        } else if (action === "ask") {
          const turn = { ...result, id: uid, question, ...(reading ? { reading } : {}) };
          if (args.topic) turn.topic = args.topic;
          next = { ...current, snapshot, messages: [...current.messages, turn] };
        } else {
          const compact = text => text.replace(/\s+/g, "");
          if (current.quizzes.some(q => compact(q.stem) === compact(result.stem))) {
            throw Error(tr("duplicate"));
          }
          const quiz = { ...result, id: uid, attempts: [], revealed: false };
          if (source) quiz.sourceId = source.id;
          if (source?.topic) quiz.topic = source.topic;
          next = { ...current, snapshot, quizzes: [...current.quizzes, quiz] };
        }
        await this.library.put(next);
        if (this.pending !== job) return;
        this.id = next.id;
        // The reader may have navigated elsewhere while waiting for a reply.
        if (action !== "ask") {
          this.tab = action;
          this.targetId = action === "lesson" ? "" : uid;
        }
      });
    } catch (error) {
      if (this.pending !== job) return;
      if (error instanceof Deleted) {
        this.notice = error.message;
        return;
      }
      this.error = error.message || tr("failed");
      this.retry = () => this.run(action, args);
    } finally {
      if (this.pending === job) this.pending = null;
      this.emit();
    }
  }
}

module.exports = { Library, Study, sourceAt, digest };
