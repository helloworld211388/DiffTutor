const { tr } = require("./i18n");
// The request contains each code row once. The local snapshot keeps a
// lookup of exactly the numbered rows shown, separately for each side.
const header = file => "--- " + file.side + ": " + file.path + " ---";
const numbered = (line, i) => String(i + 1) + ": " + line;

function formatSource(files, extrasOnly = false) {
  const parts = [];
  for (const file of files) {
    const rows = [];
    for (const range of file.ranges) {
      if (extrasOnly && range.inDiff) continue;
      range.text.split("\n").forEach((line, i) => rows.push(numbered(line, range.start - 1 + i)));
    }
    if (rows.length) parts.push([header(file), ...rows].join("\n"));
  }
  return parts.join("\n\n");
}

function codeSize(snapshot) {
  return snapshot.diff.length + formatSource(snapshot.files, true).length;
}

function rangesOf(rows, patch = new Set()) {
  const ranges = [];
  let last = -2;
  for (const [index, text] of [...rows.entries()].sort(([a], [b]) => a - b)) {
    const inDiff = patch.has(index);
    if (last + 1 === index && !!ranges.at(-1).inDiff === inDiff) {
      ranges.at(-1).text += "\n" + text;
    } else {
      ranges.push({ start: index + 1, text, ...(inDiff ? { inDiff: true } : {}) });
    }
    last = index;
  }
  return ranges;
}

function rowsOf(file) {
  const rows = new Map();
  for (const range of file.ranges) {
    range.text.split("\n").forEach((text, i) => rows.set(range.start - 1 + i, text));
  }
  return rows;
}

function patchRows(part) {
  const before = new Map(), after = new Map();
  for (const [, sign, number, text] of part.matchAll(/^([-+ ])(\d+): (.*)$/gm)) {
    const target = sign === "-" ? before : after;
    target.set(Number(number) - 1, text);
  }
  return { before, after };
}

function sourceAt(snapshot, filePath, line, side) {
  if (!Number.isSafeInteger(line) || line < 1) return;
  if (side !== undefined && side !== "before" && side !== "after") return;
  let file = snapshot.files.find(f => f.path === filePath && (!side || side === f.side)) ||
    (side === "before" && snapshot.previous?.find(f => f.path === filePath));
  // A saved citation can cover both a diff row and its newly read neighbors.
  // Join only for navigation, never add saved rows to a later model request.
  const extra = snapshot.supplements?.find(f => f.path === filePath && (!side || f.side === side));
  if (extra && !file) file = extra;
  else if (extra && file.hash && extra.hash === file.hash && extra.side === file.side) {
    const rows = new Map([...rowsOf(extra), ...rowsOf(file)]);
    file = { ...file, ranges:rangesOf(rows) };
  }
  for (const range of file?.ranges || []) {
    if (line < range.start) break;
    const snippet = range.text.split(/\r?\n/)[line - range.start];
    if (snippet !== undefined) return { file, range, snippet };
  }
}

// Present contiguous original rows together in the read-only editor, even
// when adjacent rows arrived via different parts of the prompt.
function surrounding(file, range) {
  const ranges = file.ranges;
  let begin = ranges.indexOf(range), end = begin;
  const adjacent = i => ranges[i].start + ranges[i].text.split("\n").length === ranges[i + 1].start;
  while (begin > 0 && adjacent(begin - 1)) begin--;
  while (end + 1 < ranges.length && adjacent(end)) end++;
  return { start: ranges[begin].start, text: ranges.slice(begin, end + 1).map(r => r.text).join("\n") };
}

// Only a continuous run of rows on the cited side can substantiate a block.
function lessonBlock(snapshot, step) {
  const { path, line, side } = step;
  const source = sourceAt(snapshot, path, line, side);
  if (!source?.snippet.trim()) return;
  const run = surrounding(source.file, source.range);
  const rows = run.text.split(/\r?\n/);
  const last = run.start + rows.length - 1;
  const { startLine, endLine } = step;
  if (!Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine) ||
      startLine < run.start || startLine > line || endLine < line || endLine > last) return;
  return { startLine, endLine, lines:rows.slice(startLine - run.start, endLine - run.start + 1) };
}

function stepLocation(step) {
  const range = step.startLine && step.endLine > step.startLine
    ? step.startLine + "–" + step.endLine : step.line;
  return (step.side === "before" ? tr("sourceBefore") : "") + tr("location", step.path, range);
}

module.exports = { header, numbered, formatSource, codeSize, rangesOf, rowsOf, patchRows, sourceAt, surrounding, lessonBlock, stepLocation };
