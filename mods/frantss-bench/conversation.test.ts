import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import {
  chatTurns,
  editCounts,
  effortLabel,
  liveQuestion,
  modelLabel,
  reportOf,
  titleActivity,
  toolMeta,
  toolObject,
  type ToolRow,
} from "./conversation.ts";

const edit = (input: unknown, result: string | undefined = "ok", extra: Partial<ToolRow> = {}) =>
  ({ id: "e", name: "Edit", kind: "edit", text: "{}", input, result, ...extra }) as ToolRow;

test("an agent's activity is its title without the harness's marks", () => {
  assert.equal(titleActivity("π > Use your bash tool"), "Use your bash tool");
  assert.equal(titleActivity("π ! Pick a color"), "Pick a color");
  assert.equal(titleActivity("⠙ Writing pane tests"), "Writing pane tests");
  assert.equal(titleActivity("✳ Fix rail order\nmore"), "Fix rail order");
  assert.equal(titleActivity("[ ! ] Action Required | Fix rail | demo"), "Fix rail | demo");
  assert.equal(titleActivity("Plain title"), "Plain title");
});

test("an edit counts the lines its replacement changed, once it succeeded", () => {
  assert.deepEqual(editCounts(edit({ old_string: "a\nb\nc\n", new_string: "a\nB\nb2\nc\n" })), {
    added: 2,
    removed: 1,
  });
  // Still running: no result recorded yet.
  assert.equal(
    editCounts(edit({ old_string: "a", new_string: "b" }, "ok", { result: undefined })),
    null,
  );
  assert.equal(editCounts(edit({ old_string: "a", new_string: "b" }, "no", { error: true })), null);
  assert.equal(editCounts(edit({ old_string: "a", new_string: "b", replace_all: true })), null);
  assert.deepEqual(
    editCounts(
      edit({
        edits: [
          { old_string: "x", new_string: "y" },
          { old_string: "p\nq", new_string: "p" },
        ],
      }),
    ),
    { added: 1, removed: 2 },
  );
});

test("a new file written counts its lines; an overwrite says nothing", () => {
  assert.deepEqual(editCounts(edit({ content: "a\nb\n" }, "File created successfully at: x")), {
    added: 2,
    removed: 0,
  });
  assert.equal(editCounts(edit({ content: "a\nb\n" }, "The file x has been updated")), null);
});

test("Codex patches count their + and - lines and name their one file", () => {
  const patch =
    "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-old\n+new\n+more\n context\n*** End Patch";
  const [turn] = chatTurns([
    { id: "u", role: "user", text: "go" },
    {
      id: "p",
      role: "tool",
      text: patch,
      tool: { name: "apply_patch", input: patch, callId: "c" },
    },
    { id: "r", role: "tool", text: "", tool: { name: "apply_patch", callId: "c", result: "Done" } },
  ]);
  const tools = turn.parts[1];
  assert.equal(tools.kind, "tools");
  if (tools.kind !== "tools") return;
  assert.equal(tools.rows[0].path, "src/a.ts");
  assert.deepEqual(editCounts(tools.rows[0]), { added: 2, removed: 1 });
  assert.equal(editCounts(edit("*** Begin Patch\n*** Delete File: a.ts\n*** End Patch")), null);
});

test("OMP hashline edits count replaced ranges and bodies; block edits count nothing", () => {
  const patch = (body: string) => ({ input: `*** Begin Patch\n[src/a.ts#1A2B]\n${body}` });
  assert.deepEqual(editCounts(edit(patch("PUT 3.=5:\n+one\n+two\nCUT 9.=9\nPUT >12:\n+three"))), {
    added: 3,
    removed: 4,
  });
  assert.equal(editCounts(edit(patch("PUT 4*:\n+body"))), null);
  assert.equal(editCounts(edit(patch("PUT <3 @saved"))), null);
});

test("a run says how many tests failed or passed, and nothing else", () => {
  const run = (result: string, error?: boolean) =>
    ({ id: "r", name: "Bash", kind: "run", text: "", result, error }) as ToolRow;
  assert.deepEqual(toolMeta(run("Tests  42 passed (42)\nDuration 1s")), {
    text: "42 passed",
    tone: "working",
  });
  assert.deepEqual(toolMeta(run("1 failed | 41 passed")), { text: "1 failed", tone: "blocked" });
  assert.equal(toolMeta(run("built\n}\n")), null);
  assert.deepEqual(toolMeta(run("", true)), { text: "failed", tone: "blocked" });
});

test("a question shows only while the terminal reports one: the open ask call, or Claude's report", () => {
  const turns = (result?: string) =>
    chatTurns([
      { id: "u", role: "user", text: "go" },
      {
        id: "q",
        role: "tool",
        text: "{}",
        tool: {
          name: "request_user_input",
          callId: "c",
          pending: false,
          result,
          input: { questions: [{ question: "Pick a color", options: [{ label: "Red" }] }] },
          options: [{ label: "Red" }],
        },
      },
    ]);
  const question = { kind: "question", state: "blocked" };
  assert.deepEqual(liveQuestion(turns(), question, "codex"), {
    id: "q",
    question: "Pick a color",
    options: [{ label: "Red" }],
    multi: false,
  });
  assert.equal(liveQuestion(turns(), { kind: "permission" }, "codex"), null);
  assert.equal(liveQuestion(turns(), null, "codex"), null);
  assert.equal(liveQuestion(turns("Red"), question, "codex"), null);
  assert.deepEqual(
    liveQuestion(
      [],
      { ...question, msg: "answer: Pick a color (Red · Green · Blue)" },
      "claude-code",
    ),
    {
      id: "report:answer: Pick a color (Red · Green · Blue)",
      question: "Pick a color",
      options: [{ label: "Red" }, { label: "Green" }, { label: "Blue" }],
      multi: false,
    },
  );
  assert.equal(liveQuestion([], { ...question, msg: "Pick a color" }, "omp"), null);
  // Claude report text in any other shape is shown for its terminal to answer.
  assert.deepEqual(liveQuestion([], { ...question, msg: "answer: 2 questions" }, "claude-code"), {
    id: "report:answer: 2 questions",
    question: "2 questions",
    options: [],
    multi: true,
  });
  assert.equal(
    liveQuestion([], { ...question, msg: "answer: Pick (Red)" }, "claude-code")?.multi,
    true,
  );
});

test("several questions, or several choices to tick, are only for the terminal", () => {
  const ask = (input: unknown) =>
    chatTurns([
      { id: "u", role: "user", text: "go" },
      { id: "q", role: "tool", text: "{}", tool: { name: "ask", callId: "c", input } },
    ]);
  const question = { kind: "question" };
  assert.equal(
    liveQuestion(ask({ questions: [{ question: "A?" }, { question: "B?" }] }), question, "omp")
      ?.multi,
    true,
  );
  assert.equal(
    liveQuestion(ask({ questions: [{ question: "A?", multi: true }] }), question, "omp")?.multi,
    true,
  );
});

test("a terminal record's report is read from its report object only", () => {
  assert.deepEqual(reportOf({ status: "blocked", report: { kind: "question", msg: "Pick" } }), {
    state: undefined,
    kind: "question",
    msg: "Pick",
  });
  assert.equal(reportOf({ status: "idle" }), null);
  assert.equal(reportOf(undefined), null);
});

test("models and efforts read as people say them", () => {
  assert.equal(modelLabel("claude-opus-5-5-20260101"), "Opus 5.5");
  assert.equal(modelLabel("anthropic/claude-haiku-4-5"), "Haiku 4.5");
  // The id Claude Code records for `--model haiku` in the probe sessions.
  assert.equal(modelLabel("claude-haiku-5-5"), "Haiku 5.5");
  assert.equal(modelLabel("claude-sonnet-4-20250514"), "Sonnet 4");
  assert.equal(modelLabel("claude-3-5-sonnet-20241022"), "Sonnet 3.5");
  assert.equal(modelLabel("gpt-6-luna"), "gpt-6-luna");
  assert.equal(effortLabel("high"), "High");
  assert.equal(effortLabel("xhigh"), "Extra high");
});

test("interrupt markers and injected context are not your turns", () => {
  const turns = chatTurns([
    {
      id: "c",
      role: "user",
      text: "<environment_context>\n  <cwd>/x</cwd>\n</environment_context>",
    },
    { id: "u", role: "user", text: "Touch probe.txt" },
    { id: "t", role: "tool", text: "{}", tool: { name: "Bash", command: "touch probe.txt" } },
    { id: "i", role: "user", text: "[Request interrupted by user for tool use]" },
    { id: "s", role: "user", text: "<command-name>/clear</command-name>" },
  ]);
  assert.equal(turns.length, 1);
  assert.deepEqual(
    turns[0].parts.map((part) => part.kind),
    ["user", "tools", "interrupted"],
  );
});

test("a script names its first line that does something, with … when more follow", () => {
  const run = (command: string) =>
    ({ id: "r", name: "Bash", kind: "run", text: "{}", command }) as ToolRow;
  assert.equal(toolObject(run("set -e\n# build\npnpm build\npnpm test")), "pnpm build …");
  assert.equal(toolObject(run("set -euo pipefail\n\npnpm test\n")), "pnpm test");
  assert.equal(toolObject(run("touch probe.txt")), "touch probe.txt");
  assert.equal(toolObject(run("set -e")), "set -e");
});
