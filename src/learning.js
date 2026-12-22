const { tr } = require("./i18n");
const { createHash } = require("node:crypto");
const path = require("node:path");
const { stepLocation } = require("./evidence");

function digest(text) {
  return createHash("sha256").update(text).digest("hex");
}

function language(file) {
  const ext = path.extname(file || "").toLowerCase().slice(1);
  if (/^[cm]?tsx?$/.test(ext)) return "TypeScript";
  if (/^[cm]?jsx?$/.test(ext)) return "JavaScript";
  return ({ __proto__: null, py: "Python", swift: "Swift", rs: "Rust", go: "Go", java: "Java" })[ext] || ext;
}

// A malformed archived lesson should not prevent rendering every other project.
function readable(record) {
  const { lesson, snapshot, quizzes, messages } = record || {};
  const text = s => typeof s === "string";
  const list = (xs, check) => Array.isArray(xs) && xs.every(check);
  const optional = s => s == null || text(s);
  const location = step => text(step?.path) && ["before","after"].includes(step.side) && Number.isSafeInteger(step.line);
  return text(record?.id) && optional(record.repo) && Number.isFinite(record.createdAt)
    && optional(snapshot?.label) && text(snapshot?.revision)
    && list(snapshot.files, f => text(f?.path) && list(f.ranges, r => Number.isSafeInteger(r?.start) && text(r.text)))
    && text(lesson?.title) && lesson.title && [lesson.summary, lesson.concept, lesson.why].every(optional)
    && (lesson.takeaways === undefined || list(lesson.takeaways, text))
    && list(lesson.tour, s => location(s) && text(s.title) && text(s.body)
      && ["core","support"].includes(s.role) && text(s.syntax?.term) && text(s.syntax.meaning)
      && Number.isSafeInteger(s.startLine) && Number.isSafeInteger(s.endLine)
      && s.startLine > 0 && s.startLine <= s.line && s.line <= s.endLine)
    && list(messages, m => text(m?.question) && text(m.answer) && text(m.id) && list(m.refs, location))
    && list(quizzes, q => text(q?.stem) && text(q.explanation) && list(q.options, text)
      && list(q.attempts, Number.isInteger) && list(q.feedback, text) && list(q.refs, location)
      && Number.isSafeInteger(q.correct));
}

// Use the name of the core concept (-1) or a guide step's language-specific
// syntax. No fuzzy merging: similar names can mean different things.
function topicOf(record, index = -1) {
  if (!record || record.snapshot.localLesson || !Number.isInteger(index)) return;
  const step = record.lesson.tour[index];
  const term = index === -1 ? record.lesson.concept : step?.syntax?.term;
  if (typeof term !== "string" || !term.trim()) return;
  const dialect = step ? language(step.path) : "";
  const name = term.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
  return { term, dialect, key: digest(dialect + "\0" + name) };
}

function practiceTarget(record, sourceId) {
  if (typeof sourceId !== "string" || !/^syntax:\d+$/.test(sourceId)) return;
  const index = Number(sourceId.slice(7));
  const topic = topicOf(record, index);
  if (!topic) return;
  const step = record.lesson.tour[index];
  return { id: sourceId, topic: topic.key,
    question: tr("practicePrompt", topic.term, stepLocation(step)) };
}

// Compact read-only index used for both local and cross-project search.
// Deliberately omit code, conversations' answers and quiz solutions.
const summaries = new WeakMap();
function summarize(record, project, repo) {
  if (summaries.has(record)) return summaries.get(record);
  const { lesson, quizzes, messages } = record;
  const focus = topicOf(record);
  const topics = new Map();
  for (let i = -1; i < lesson.tour.length; i++) {
    const topic = i === -1 ? focus : topicOf(record, i);
    if (topic) topics.set(topic.key, { ...topic, questions: 0, attempted: 0, firstSolved: 0, revealed: 0 });
  }
  for (const message of messages) {
    const topic = topics.get(message.topic || focus?.key);
    if (topic) topic.questions++;
  }
  for (const quiz of quizzes) {
    const topic = topics.get(quiz.topic || focus?.key);
    if (!topic) continue;
    if (quiz.revealed) topic.revealed++;
    else if (quiz.attempts.length) {
      topic.attempted++;
      if (quiz.attempts[0] === quiz.correct) topic.firstSolved++;
    }
  }
  const item = {
    id: record.id, label: record.snapshot.label, createdAt: record.createdAt,
    project, repo: repo || record.repo || tr("oldProject"), topics: [...topics.values()],
    title: lesson.title, summary: lesson.summary,
    questions: messages.map(({id, question, topic}) => ({id, question, topic:topic || focus?.key})),
    quizCount: quizzes.length,
  };
  summaries.set(record, item);
  return item;
}

function aggregate(items, preferences) {
  const totals = new Map();
  for (const item of items) {
    for (const stat of item.topics) {
      const {term, dialect, key} = stat;
      if (!totals.has(key)) {
        totals.set(key, {term, dialect, key, lessons:0, projects:new Set(), counts:new Map(), preference:preferences[key],
          questions:0, attempted:0, firstSolved:0, revealed:0});
      }
      const topic = totals.get(key);
      topic.lessons++;
      topic.projects.add(item.project);
      for (const field of ["questions", "attempted", "firstSolved", "revealed"]) topic[field] += stat[field];
    }
    for (const {question, topic} of item.questions) {
      const counts = totals.get(topic)?.counts;
      if (counts) counts.set(question, (counts.get(question) || 0) + 1);
    }
  }
  return [...totals.values()].map(({counts, projects, ...topic}) => ({
    ...topic, projects:projects.size,
    repeated:[...counts].filter(([, n]) => n > 1).sort((a,b) => b[1] - a[1]).slice(0, 3),
  }))
    .sort((a,b) => (b.attempted - b.firstSolved) - (a.attempted - a.firstSolved)
      || b.projects - a.projects || b.questions - a.questions || b.lessons - a.lessons);
}

function preview(record) {
  const {title, summary, concept, why, takeaways, tour} = record.lesson;
  return {
    id:record.id, title, summary, concept, why, takeaways,
    tour:tour.map(({title, body}) => ({title, body})),
    messages:record.messages.map(({question,answer}) => ({question,answer})),
    quizzes:record.quizzes.map(q => ({
      stem:q.stem,
      outcome:q.revealed ? tr("revealed") : !q.attempts.length ? tr("unanswered")
        : q.attempts[0] === q.correct ? tr("solved") : tr("missed"),
      explanation:q.revealed || q.attempts.length ? q.explanation : undefined,
    })),
  };
}

module.exports = { aggregate, digest, practiceTarget, preview, readable, summarize, topicOf };
