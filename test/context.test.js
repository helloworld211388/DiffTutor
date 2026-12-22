const test = require("node:test");
const assert = require("node:assert/strict");
const {
  buildFileContext,
  findContainingSymbolRange,
  truncateText,
} = require("../src/context");

test("uses the complete modified file when it is small", () => {
  assert.deepEqual(
    buildFileContext("first\nsecond", { newStart: 1, newCount: 1 }),
    { kind: "full", text: "first\nsecond" },
  );
});

test("respects the selected-context budget even for a small file", () => {
  const context = buildFileContext(
    Array.from({ length: 30 }, (_, index) => `line ${index + 1}`).join("\n"),
    { newStart: 15, newCount: 1 },
    { fullFileMaxCharacters: 1000, maxSelectedCharacters: 80 },
  );

  assert.equal(context.kind, "window");
  assert.ok(context.text.length <= 80);
  assert.match(context.text, /Context truncated/);
});

test("truncates text without exceeding the total character budget", () => {
  assert.equal(truncateText("abcdefghij", 8, "[...]"), "abc[...]");
  assert.equal(truncateText("abc", 8, "[...]"), "abc");
});

test("uses the containing function for a large file", () => {
  const lines = Array.from({ length: 500 }, (_, index) => `line ${index + 1}`);
  const context = buildFileContext(lines.join("\n"), { newStart: 301, newCount: 2 }, {
    fullFileMaxCharacters: 100,
    maxSelectedCharacters: 10000,
    symbolRange: { startLine: 280, endLine: 330 },
  });

  assert.equal(context.kind, "symbol");
  assert.match(context.text, /\[Lines 1-80 of 500\]/);
  assert.match(context.text, /\[Lines 281-331 of 500\]/);
  assert.doesNotMatch(context.text, /line 200\n/);
});

test("finds the smallest function or class containing the hunk", () => {
  const range = findContainingSymbolRange([
    {
      kind: 4,
      range: { start: { line: 10 }, end: { line: 100 } },
      children: [
        {
          kind: 5,
          range: { start: { line: 30 }, end: { line: 50 } },
          children: [],
        },
      ],
    },
  ], 35, 36);

  assert.deepEqual(range, { startLine: 30, endLine: 50 });
});
