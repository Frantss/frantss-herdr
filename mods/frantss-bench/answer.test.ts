import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { answerSteps, harnessOf, permissionSteps, stepArgs } from "./answer.ts";

test("agents are mapped by what they report, else their program; others have no keys", () => {
  assert.equal(harnessOf("claude-code"), "claude");
  assert.equal(harnessOf(null, "claude"), "claude");
  assert.equal(harnessOf("codex"), "codex");
  assert.equal(harnessOf("omp"), "omp");
  assert.equal(harnessOf("pi", "pi"), null);
});

test("a choice is its number for Claude and Codex, the cursor moved for OMP", () => {
  const second = { kind: "option", index: 1 } as const;
  assert.deepEqual(answerSteps("claude", second, 3), [{ keys: ["2"] }]);
  assert.deepEqual(answerSteps("codex", second, 3), [{ keys: ["2"] }]);
  assert.deepEqual(answerSteps("omp", second, 3), [{ keys: ["down", "enter"] }]);
  assert.equal(answerSteps("claude", { kind: "option", index: 3 }, 3), null);
});

test("your own answer opens each harness's free answer, then types the text", () => {
  const other = { kind: "other", text: " Purple " } as const;
  assert.deepEqual(answerSteps("claude", other, 3), [{ keys: ["4"] }, { text: "Purple" }]);
  assert.deepEqual(answerSteps("codex", other, 3), [
    { keys: ["down", "down", "down", "tab"] },
    { text: "Purple" },
  ]);
  assert.deepEqual(answerSteps("omp", other, 3), [
    { keys: ["down", "down", "down", "enter"] },
    { text: "Purple" },
  ]);
  assert.equal(answerSteps("claude", { kind: "other", text: "x" }, 9), null);
  assert.equal(answerSteps("omp", { kind: "other", text: "  " }, 3), null);
});

test("skip is Esc; permissions take each harness's approve and deny keys", () => {
  assert.deepEqual(answerSteps("omp", { kind: "skip" }, 3), [{ keys: ["esc"] }]);
  assert.deepEqual(permissionSteps("claude", true), [{ keys: ["1"] }]);
  assert.deepEqual(permissionSteps("claude", false), [{ keys: ["esc"] }]);
  assert.deepEqual(permissionSteps("codex", true), [{ keys: ["y"] }]);
  assert.deepEqual(permissionSteps("codex", false), [{ keys: ["esc"] }]);
  assert.deepEqual(permissionSteps("omp", true), [{ keys: ["enter"] }]);
  assert.deepEqual(permissionSteps("omp", false), [{ keys: ["esc"] }]);
});

test("steps become hc keys, and forced sends for text into a blocked prompt", () => {
  assert.deepEqual(stepArgs("t4", { keys: ["down", "enter"] }), ["keys", "t4", "down", "enter"]);
  assert.deepEqual(stepArgs("t4", { text: "Purple" }), ["send", "--force", "t4", "Purple"]);
});
