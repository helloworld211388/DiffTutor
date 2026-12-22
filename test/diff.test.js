const test = require("node:test");
const assert = require("node:assert/strict");
const { createAddedFileDiff, parseUnifiedDiff, hunkLine, compactDiff } = require("../src/diff");

test("parses added and deleted unified diff hunks", () => {
  const diff = [
    "diff --git a/example.py b/example.py",
    "index 1111111..2222222 100644",
    "--- a/example.py",
    "+++ b/example.py",
    "@@ -2,2 +2,3 @@ def example():",
    " keep",
    "+added",
    " keep",
    "@@ -10,2 +11,0 @@ def removed():",
    "-old one",
    "-old two",
  ].join("\n");

  const hunks = parseUnifiedDiff(diff);
  assert.equal(hunks.length, 2);
  assert.deepEqual(
    {
      oldStart: hunks[0].oldStart,
      oldCount: hunks[0].oldCount,
      newStart: hunks[0].newStart,
      newCount: hunks[0].newCount,
      section: hunks[0].section,
    },
    { oldStart: 2, oldCount: 2, newStart: 2, newCount: 3, section: "def example():" },
  );
  assert.equal(hunks[0].firstChangedNewLine, 3);
  assert.equal(hunks[1].firstChangedNewLine, 11);
  assert.match(hunks[1].diff, /-old two/);
});

test("maps hunk starts to zero-based document lines", () => {
  assert.equal(hunkLine({ newStart: 8 }, 20), 7);
  assert.equal(hunkLine({ newStart: 8, firstChangedNewLine: 11 }, 20), 10);
  assert.equal(hunkLine({ newStart: 50 }, 10), 9);
  assert.equal(hunkLine({ newStart: 0 }, 0), 0);
});

test("creates one added-file hunk for an untracked file", () => {
  const diff = createAddedFileDiff("first\nsecond\n");
  assert.equal(diff, "@@ -0,0 +1,2 @@\n+first\n+second");
  assert.equal(parseUnifiedDiff(diff).length, 1);
  assert.equal(parseUnifiedDiff(diff)[0].firstChangedNewLine, 1);
});

test("compactDiff retains both ends of multi-hunk changes without exceeding the supplied budget", () => {
  const diff = ["--- a/file.ts", "+++ b/file.ts", ...Array.from({ length: 8 }, (_, n) =>
    "@@ -" + (n + 1) + " +" + (n + 1) + " @@\n-" + "old".repeat(30) + "\n+replacement" + n,
  )].join("\n");
  const hunks = parseUnifiedDiff(diff);
  const sample = compactDiff(diff, hunks, 360);
  assert.match(sample, /\+1: replacement0[\s\S]*\+8: replacement7/);
  for (let budget = 0; budget <= diff.length; budget++) {
    assert.ok(compactDiff(diff, hunks, budget).length <= budget);
  }
  const full = compactDiff(diff, hunks, 5000);
  assert.equal(full.replace(/^([+-])\d+: /gm, "$1"), diff);
});
