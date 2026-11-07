import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import {
  addedFileHunk,
  changedTreeRows,
  codeRows,
  Drafts,
  fileListRows,
  folderChanges,
  lineMapping,
  parseDiffMarks,
  parseWorkingDiff,
  textLines,
  treeIndex,
  treeRows,
  unquotePath,
} from "./code.ts";
import { askQuestion, chatTurns, toolObject, worktreePath } from "./conversation.ts";

test("diff marks give current line numbers, removed lines with their old numbers", () => {
  const marks = parseDiffMarks(
    [
      "diff --git a/f b/f",
      "--- a/f",
      "+++ b/f",
      "@@ -2,2 +2,3 @@",
      "-old two",
      "-old three",
      "+new two",
      "+new three",
      "+new four",
      "@@ -9 +10,0 @@",
      "-gone",
      "\\ No newline at end of file",
    ].join("\n"),
  );
  assert.deepEqual([...marks.added], [2, 3, 4]);
  assert.deepEqual(
    [...marks.removed],
    [
      [
        2,
        [
          { old: 2, text: "old two" },
          { old: 3, text: "old three" },
        ],
      ],
      // A hunk that adds nothing names the line before the removal.
      [11, [{ old: 9, text: "gone" }]],
    ],
  );
});

test("saved lines map to the file now around inserted, removed and changed lines", () => {
  // One line inserted at the top, saved line 3 changed, saved line 6 removed.
  const toNow = lineMapping(
    [
      "@@ -0,0 +1 @@",
      "+new top",
      "@@ -3 +4 @@",
      "-was three",
      "+is three",
      "@@ -6 +6,0 @@",
      "-gone",
    ].join("\n"),
  );
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map(toNow), [2, 3, null, 5, 6, null, 7]);
  assert.equal(lineMapping("")(4), 4);
});

test("code rows put removed lines before the line they preceded, and after the last line", () => {
  const rows = codeRows(["a", "b"], {
    added: new Set([2]),
    removed: new Map([[3, [{ old: 3, text: "c" }]]]),
  });
  assert.deepEqual(
    rows.map((row) =>
      row.kind === "line" ? `${row.number}${row.added ? "+" : ""}` : `-${row.old}`,
    ),
    ["1", "2+", "-3"],
  );
});

test("text lines drop the final newline and carriage returns", () => {
  assert.deepEqual(textLines("a\r\nb\n"), ["a", "b"]);
  assert.deepEqual(textLines(""), []);
  assert.deepEqual(textLines("\n"), [""]);
});

const PATCH = [
  "diff --git a/src/a.ts b/src/a.ts",
  "index 1..2 100644",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,3 +1,3 @@",
  " keep",
  "-  old()",
  "+  next()",
  " keep",
  "@@ -10,2 +10,3 @@",
  " ten",
  "+",
  "+  added()",
  'diff --git "a/odd\\tname" "b/odd\\tname"',
  "deleted file mode 100644",
  '--- "a/odd\\tname"',
  "+++ /dev/null",
  "@@ -1 +0,0 @@",
  "-bye",
  "",
].join("\n");

test("the working diff splits into files and hunks named by their changed lines", () => {
  const files = parseWorkingDiff(PATCH);
  assert.deepEqual([...files.keys()], ["src/a.ts", "odd\tname"]);
  const [first, second] = files.get("src/a.ts").hunks;
  assert.equal(first.title, "next()");
  assert.equal(first.line, 2);
  assert.deepEqual([first.add, first.del], [1, 1]);
  // A blank added line is not a title.
  assert.equal(second.title, "added()");
  assert.equal(second.line, 11);
  const gone = files.get("odd\tname");
  assert.equal(gone.deleted, true);
  assert.equal(gone.hunks[0].line, 1);
});

test("a hunk keeps its key while its text is unchanged, wherever it moves", () => {
  const before = parseWorkingDiff(PATCH).get("src/a.ts").hunks[1];
  const moved = parseWorkingDiff(PATCH.replace("@@ -10,2 +10,3 @@", "@@ -40,2 +40,3 @@")).get(
    "src/a.ts",
  ).hunks[1];
  const edited = parseWorkingDiff(PATCH.replace("+  added()", "+  added(1)")).get("src/a.ts")
    .hunks[1];
  assert.equal(moved.key, before.key);
  assert.notEqual(edited.key, before.key);
});

test("Git's quoted paths read back, and a bad quote is refused", () => {
  assert.equal(unquotePath('"a\\"b"'), 'a"b');
  assert.equal(unquotePath('"caf\\303\\251"'), "café");
  assert.equal(unquotePath("plain"), "plain");
  assert.equal(unquotePath('"broken'), null);
});

test("a new file is one hunk adding every line", () => {
  const hunk = addedFileHunk("new.ts", "one\ntwo\n");
  assert.deepEqual([hunk.add, hunk.del, hunk.line, hunk.title], [2, 0, 1, "one"]);
});

test("the tree lists folders before files and opens only open folders", () => {
  const index = treeIndex(["src/b.ts", "README.md", "src/lib/a.ts", "docs/x.md"]);
  assert.deepEqual(
    treeRows(index, new Set(["src"])).map((row) => `${"  ".repeat(row.depth)}${row.name}`),
    ["docs", "src", "  lib", "  b.ts", "README.md"],
  );
});

test("changed folders start expanded and only explicitly collapsed folders hide children", () => {
  const paths = ["src/lib/a.ts", "src/b.ts", "docs/readme.md"];
  assert.deepEqual(
    changedTreeRows(paths, new Set()).map((row) => row.path),
    ["docs", "docs/readme.md", "src", "src/lib", "src/lib/a.ts", "src/b.ts"],
  );
  const collapsed = new Set(["src/lib", "src"]);
  assert.deepEqual(
    changedTreeRows(paths, collapsed).map((row) => row.path),
    ["docs", "docs/readme.md", "src"],
  );
  collapsed.delete("src");
  const reopened = changedTreeRows([...paths, "fresh/nested/new.ts"], collapsed);
  assert.deepEqual(
    reopened.map((row) => row.path),
    [
      "docs",
      "docs/readme.md",
      "fresh",
      "fresh/nested",
      "fresh/nested/new.ts",
      "src",
      "src/lib",
      "src/b.ts",
    ],
  );
  assert.equal(reopened.find((row) => row.path === "src/lib")?.open, false);
  assert.deepEqual([...collapsed], ["src/lib"]);
  assert.deepEqual(changedTreeRows([], collapsed), []);
});

test("the flat file list keeps each full path once and distinguishes duplicate names", () => {
  const rows = fileListRows(["src/a.ts", "README.md", "test/a.ts", "src/a.ts"]);
  assert.deepEqual(rows, [
    { path: "README.md", name: "README.md", directory: "", depth: 0, folder: false, open: false },
    { path: "src/a.ts", name: "a.ts", directory: "src", depth: 0, folder: false, open: false },
    { path: "test/a.ts", name: "a.ts", directory: "test", depth: 0, folder: false, open: false },
  ]);
  assert.deepEqual(fileListRows([]), []);
});

test("folder changes reach every ancestor without coloring unchanged folders", () => {
  const changes = folderChanges([
    { path: "src/new/deep/a.ts", status: "added" },
    { path: "src/new/b.ts", status: "untracked" },
    { path: "removed/nested/old.ts", status: "deleted" },
    { path: "README.md", status: "modified" },
  ]);
  assert.equal(changes.get("src"), "added");
  assert.equal(changes.get("src/new"), "added");
  assert.equal(changes.get("src/new/deep"), "added");
  assert.equal(changes.get("removed"), "deleted");
  assert.equal(changes.get("removed/nested"), "deleted");
  assert.equal(changes.get("docs"), undefined);
  assert.equal(changes.has(""), false);
  assert.equal(changes.has("src/new/deep/a.ts"), false);
  assert.equal(folderChanges([]).size, 0);
});

test("a modified sibling colors the parent but not an added-only child folder", () => {
  const changes = folderChanges([
    { path: "src/new/a.ts", status: "added" },
    { path: "src/existing.ts", status: "modified" },
    { path: "src/old/gone.ts", status: "deleted" },
  ]);
  assert.equal(changes.get("src"), "modified");
  assert.equal(changes.get("src/new"), "added");
  assert.equal(changes.get("src/old"), "deleted");
});

test("mixed folder changes are modified regardless of input order", () => {
  for (const statuses of [
    ["added", "modified"],
    ["added", "deleted"],
    ["untracked", "deleted"],
    ["deleted", "modified"],
    ["added", "renamed"],
    ["renamed"],
    ["added", "modified", "deleted"],
    ["deleted", "added", "modified"],
    ["modified", "deleted", "added"],
  ]) {
    for (const order of [statuses, [...statuses].reverse()]) {
      const changes = folderChanges(
        order.map((status, index) => ({ path: `src/nested/${index}.ts`, status })),
      );
      assert.equal(changes.get("src"), "modified", order.join(", "));
      assert.equal(changes.get("src/nested"), "modified", order.join(", "));
    }
  }
});

test("transcript turns start at your messages and join each tool call with its result", () => {
  const turns = chatTurns([
    { id: "a", role: "assistant", text: "before any message" },
    { id: "u1", role: "user", text: "fix it" },
    { id: "t1", role: "tool", text: "{}", tool: { name: "Edit", path: "src/a.ts", callId: "c1" } },
    {
      id: "t2",
      role: "tool",
      text: "{}",
      tool: { name: "Bash", command: "pnpm test", callId: "c2" },
    },
    { id: "r1", role: "tool", text: "", tool: { name: "Edit", callId: "c1", result: "" } },
    {
      id: "r2",
      role: "tool",
      text: "",
      tool: { name: "Bash", callId: "c2", result: "ok\n3 passed\n", error: false },
    },
    { id: "a2", role: "assistant", text: "Done." },
  ]);
  assert.equal(turns.length, 2);
  const [, latest] = turns;
  assert.deepEqual(
    latest.parts.map((part) => part.kind),
    ["user", "tools", "assistant"],
  );
  const tools = latest.parts[1];
  assert.equal(tools.kind, "tools");
  if (tools.kind !== "tools") return;
  assert.deepEqual(
    tools.rows.map((row) => [row.kind, row.result]),
    [
      ["edit", ""],
      ["run", "ok\n3 passed\n"],
    ],
  );
  assert.deepEqual([...latest.edited], ["src/a.ts"]);
});

test("an ask tool's question comes from its recorded input, one question at a time", () => {
  const row = (input: unknown) => ({
    id: "x",
    name: "AskUserQuestion",
    kind: "ask" as const,
    text: "raw",
    input,
  });
  assert.equal(askQuestion(row({ questions: [{ question: "Split or tab?" }] })), "Split or tab?");
  assert.equal(
    askQuestion(row({ questions: [{ question: "A?" }, { question: "B?" }] })),
    "2 questions",
  );
  assert.equal(askQuestion(row("free text")), "raw");
});

test("recorded paths open only inside the worktree", () => {
  assert.equal(worktreePath("/repo/src/a.ts", "/repo"), "src/a.ts");
  assert.equal(worktreePath("src/a.ts", "/repo"), "src/a.ts");
  assert.equal(worktreePath("/repo-other/a.ts", "/repo"), null);
  assert.equal(worktreePath("../a.ts", "/repo"), null);
  assert.equal(worktreePath("/etc/passwd", "/repo"), null);
});

test("a late send clears only the draft generation it sent, open or saved", () => {
  const drafts = new Drafts();
  drafts.open("a");
  drafts.edit("fix it");
  const sent = drafts.version;
  // Typed again with the same words while the send runs: a new draft, which stays.
  drafts.edit("fix i");
  drafts.edit("fix it");
  assert.equal(drafts.sent("a", sent), false);
  assert.equal(drafts.text, "fix it");

  // Moved to another change before the send finished: the saved draft goes, the open one stays.
  drafts.open("a");
  drafts.edit("note");
  const second = drafts.version;
  drafts.open("b");
  drafts.edit("other");
  assert.equal(drafts.sent("a", second), false);
  assert.equal(drafts.text, "other");
  assert.equal(drafts.open("a"), "");
});

test("restoring a draft into the input is not an edit, and a send of it clears it", () => {
  const store = new Map<string, string>([["a", "kept"]]);
  const drafts = new Drafts({
    get: (key) => store.get(key) ?? null,
    set: (key, text) => store.set(key, text),
    remove: (key) => store.delete(key),
  });
  assert.equal(drafts.open("a"), "kept");
  const version = drafts.version;
  drafts.edit("kept");
  drafts.settle();
  assert.equal(drafts.version, version);
  assert.equal(drafts.sent("a", version), true);
  assert.equal(drafts.text, "");
  assert.equal(store.has("a"), false);
});

test("a late send leaves a newer draft written after reopening, in the input and in storage", () => {
  const store = new Map<string, string>();
  const drafts = new Drafts({
    get: (key) => store.get(key) ?? null,
    set: (key, text) => store.set(key, text),
    remove: (key) => store.delete(key),
  });
  drafts.open("a");
  drafts.settle();
  drafts.edit("sent");
  const version = drafts.version;
  drafts.open("b");
  drafts.settle();
  drafts.edit("b draft");
  drafts.open("a");
  drafts.settle();
  drafts.edit("newer A draft");
  assert.equal(drafts.sent("a", version), false);
  assert.equal(drafts.text, "newer A draft");
  assert.equal(store.get("a"), "newer A draft");
  assert.equal(store.get("b"), "b draft");
});

test("a tool row names its file or command, never raw JSON arguments", () => {
  const row = (name: string, kind: "edit" | "run" | "other", text: string, extra = {}) => ({
    id: "x",
    name,
    kind,
    text,
    ...extra,
  });
  assert.equal(toolObject(row("Edit", "edit", "{}", { path: "src/a.ts" })), "a.ts");
  assert.equal(toolObject(row("Bash", "run", "{}", { command: "pnpm test\nmore" })), "pnpm test …");
  assert.equal(
    toolObject(row("apply_patch", "edit", '{"input":"*** Begin Patch"}')),
    "apply_patch",
  );
  assert.equal(toolObject(row("custom", "other", '["a"]')), "");
  assert.equal(toolObject(row("custom", "other", "plain words\nmore")), "plain words");
});
