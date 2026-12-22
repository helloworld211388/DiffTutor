const DEFAULT_FULL_FILE_MAX_CHARACTERS = 20000;
const DEFAULT_MAX_SELECTED_CHARACTERS = 30000;
const HEADER_LINES = 80;
const SURROUNDING_LINES = 120;

// VS Code SymbolKind values for Class, Method, Constructor, and Function.
const CONTAINER_SYMBOL_KINDS = new Set([4, 5, 8, 11]);

function clamp(value, minimum, maximum) {
  return Math.min(Math.max(value, minimum), maximum);
}

function symbolRange(symbol) {
  return symbol?.range ?? symbol?.location?.range;
}

function findContainingSymbolRange(symbols, startLine, endLine) {
  let best;

  function visit(symbol) {
    const range = symbolRange(symbol);
    if (
      range &&
      CONTAINER_SYMBOL_KINDS.has(symbol.kind) &&
      range.start.line <= startLine &&
      range.end.line >= endLine
    ) {
      const span = range.end.line - range.start.line;
      if (!best || span < best.span) {
        best = {
          startLine: range.start.line,
          endLine: range.end.line,
          span,
        };
      }
    }

    for (const child of symbol.children ?? []) {
      visit(child);
    }
  }

  for (const symbol of symbols ?? []) {
    visit(symbol);
  }

  if (!best) {
    return undefined;
  }
  return { startLine: best.startLine, endLine: best.endLine };
}

function mergeRanges(ranges) {
  const sorted = ranges
    .filter((range) => range.startLine <= range.endLine)
    .sort((left, right) => left.startLine - right.startLine);
  const merged = [];

  for (const range of sorted) {
    const previous = merged.at(-1);
    if (previous && range.startLine <= previous.endLine + 1) {
      previous.endLine = Math.max(previous.endLine, range.endLine);
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

function renderRanges(lines, ranges) {
  return ranges
    .map(
      ({ startLine, endLine }) =>
        `[Lines ${startLine + 1}-${endLine + 1} of ${lines.length}]\n${lines
          .slice(startLine, endLine + 1)
          .join("\n")}`,
    )
    .join("\n\n[... omitted ...]\n\n");
}

function truncateText(text, maxCharacters, marker) {
  if (text.length <= maxCharacters) {
    return text;
  }
  if (maxCharacters <= 0) {
    return "";
  }
  if (marker.length >= maxCharacters) {
    return marker.slice(0, maxCharacters);
  }
  return `${text.slice(0, maxCharacters - marker.length)}${marker}`;
}

function buildFileContext(documentText, hunk, options = {}) {
  const fullFileMaxCharacters =
    options.fullFileMaxCharacters ?? DEFAULT_FULL_FILE_MAX_CHARACTERS;
  const maxSelectedCharacters =
    options.maxSelectedCharacters ?? DEFAULT_MAX_SELECTED_CHARACTERS;
  if (
    documentText.length <= fullFileMaxCharacters &&
    documentText.length <= maxSelectedCharacters
  ) {
    return { kind: "full", text: documentText };
  }

  const lines = documentText.split(/\r?\n/);
  const lastLine = Math.max(0, lines.length - 1);
  const changedStart = clamp(Math.max(1, hunk.newStart ?? 1) - 1, 0, lastLine);
  const changedEnd = clamp(
    changedStart + Math.max(1, hunk.newCount ?? 1) - 1,
    changedStart,
    lastLine,
  );
  const localRange = {
    startLine: Math.max(0, changedStart - SURROUNDING_LINES),
    endLine: Math.min(lastLine, changedEnd + SURROUNDING_LINES),
  };
  const candidateRange = options.symbolRange ?? localRange;
  const candidateText = lines
    .slice(candidateRange.startLine, candidateRange.endLine + 1)
    .join("\n");
  const selectedRange =
    candidateText.length <= maxSelectedCharacters * 0.8 ? candidateRange : localRange;
  const ranges = mergeRanges([
    { startLine: 0, endLine: Math.min(lastLine, HEADER_LINES - 1) },
    selectedRange,
  ]);
  let text = renderRanges(lines, ranges);
  text = truncateText(text, maxSelectedCharacters, "\n\n[Context truncated]");

  return {
    kind: options.symbolRange && selectedRange === candidateRange ? "symbol" : "window",
    text,
  };
}

module.exports = {
  buildFileContext,
  findContainingSymbolRange,
  truncateText,
};
