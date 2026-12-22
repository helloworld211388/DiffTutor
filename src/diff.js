const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

function finishHunk(hunk) {
  let oldLine = hunk.oldStart;
  let newLine = hunk.newStart;
  let firstChangedNewLine;

  for (const line of hunk.lines.slice(1)) {
    if (line.startsWith("+")) {
      firstChangedNewLine ??= newLine;
      newLine += 1;
    } else if (line.startsWith("-")) {
      firstChangedNewLine ??= newLine;
      oldLine += 1;
    } else if (!line.startsWith("\\")) {
      oldLine += 1;
      newLine += 1;
    }
  }

  hunk.firstChangedNewLine = firstChangedNewLine ?? hunk.newStart;
  hunk.diff = hunk.lines.join("\n");
  delete hunk.lines;
  return hunk;
}

function parseUnifiedDiff(diffText) {
  const lines = diffText.split(/\r?\n/);
  const hunks = [];
  let current = null;

  for (const line of lines) {
    const match = HUNK_HEADER.exec(line);
    if (match) {
      if (current) {
        hunks.push(finishHunk(current));
      }

      const oldStart = Number(match[1]);
      const oldCount = match[2] === undefined ? 1 : Number(match[2]);
      const newStart = Number(match[3]);
      const newCount = match[4] === undefined ? 1 : Number(match[4]);

      current = {
        oldStart,
        oldCount,
        newStart,
        newCount,
        section: match[5].trim(),
        lines: [line],
      };
      continue;
    }

    if (current) {
      if (line.startsWith("diff --git ") || line.startsWith("@@ ")) {
        hunks.push(finishHunk(current));
        current = null;
      } else {
        current.lines.push(line);
      }
    }
  }

  if (current) {
    hunks.push(finishHunk(current));
  }

  return hunks;
}

function hunkLine(hunk, documentLineCount) {
  const requestedLine = Math.max(0, (hunk.firstChangedNewLine ?? hunk.newStart) - 1);
  return Math.min(requestedLine, Math.max(0, documentLineCount - 1));
}

function createAddedFileDiff(text) {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") {
    lines.pop();
  }
  if (lines.length === 0) {
    return "";
  }

  return [
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((line) => `+${line}`),
  ].join("\n");
}

// Number the real hunk before any clipping. A context line belongs to the
// after side. Deletions have their own namespace, even at the same number.
function* numberedRows(hunk) {
  let old = hunk.oldStart, next = hunk.newStart;
  for (const row of hunk.diff.split("\n").slice(1)) {
    const kind = row[0];
    if (kind === "\\") { yield row; continue; }
    if (kind !== "+" && kind !== "-" && kind !== " ") continue;
    const number = kind === "-" ? old : next;
    if (kind !== "-") next++;
    if (kind !== "+") old++;
    yield kind + number + ": " + row.slice(1);
  }
}

// Keep complete, separately addressable rows from both sides. Never give a
// clipped prefix a line number that would pass for a complete line.
function compactDiff(patch, hunks, budget) {
  if (!hunks.length) return patch.length <= budget ? patch : "";
  const prefix = patch.slice(0, patch.indexOf("\n@@ "));
  let result = prefix;
  if (patch.length <= budget) {
    for (const hunk of hunks) {
      result += "\n" + hunk.diff.split("\n", 1)[0];
      for (const row of numberedRows(hunk)) result += "\n" + row;
    }
    if (result.length <= budget) return result;
  }
  const marker = "\n[Diff truncated]";
  let left = budget - prefix.length - marker.length;
  const count = Math.min(hunks.length, Math.max(1, Math.floor(left / 86)));
  result = prefix;
  for (let i = 0; i < count && left > 0; i++) {
    const h = hunks[count === 1 ? 0 : Math.round(i * (hunks.length - 1) / (count - 1))];
    const header = "\n" + h.diff.match(/^@@ .*? @@/)[0];
    let room = Math.floor(left / (count - i)) - header.length;
    if (room < 6) continue;
    const rows = [];
    const first = new Set();
    let size = 0;
    for (const row of numberedRows(h)) {
      if (!/^[+-]/.test(row) || row.length + 1 > room) continue;
      const initial = !first.has(row[0]);
      if (initial || size < room) {
        if (initial) first.add(row[0]);
        rows.push({ row, initial });
        size += row.length + 1;
      }
      if (first.size === 2 && size >= room) break;
    }
    for (const item of [...rows].sort((a,b) => Number(b.initial) - Number(a.initial))) {
      if (item.row.length + 1 <= room) {
        item.use = true;
        room -= item.row.length + 1;
      }
    }
    const part = header + rows.filter(r => r.use).map(r => "\n" + r.row).join("");
    result += part;
    left -= part.length;
  }
  return result === prefix ? "" : result + marker;
}

module.exports = { createAddedFileDiff, parseUnifiedDiff, hunkLine, compactDiff };
