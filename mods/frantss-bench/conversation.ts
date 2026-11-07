// Pure helpers for Chat: a recorded transcript as turns, tool calls joined with their results,
// what each tool row says and changed, the question the agent waits on, and whether a recorded
// path lies in the worktree. No Herdr calls, so tests run them as is.
import type { TranscriptItem } from "./agent-transcript.ts";
import { baseName, textLines } from "./code.ts";

export type ToolKind = "read" | "search" | "edit" | "run" | "ask" | "other";

const KINDS: [RegExp, ToolKind][] = [
  [/^(askuserquestion|ask|request_user_input|question)$/, "ask"],
  [/(read|view|cat|open)/, "read"],
  [/(grep|search|glob|find|^ls$|list)/, "search"],
  [/(edit|write|patch|apply|replace|create|insert)/, "edit"],
  [/(bash|shell|exec|run|command|terminal)/, "run"],
];

// What a tool row says it did, done and in progress.
export const VERBS: Record<ToolKind, [string, string]> = {
  read: ["Read", "Reading"],
  search: ["Searched", "Searching"],
  edit: ["Edited", "Editing"],
  run: ["Ran", "Running"],
  ask: ["Ask", "Asking"],
  other: ["", ""],
};

export const toolKind = (name: string): ToolKind =>
  KINDS.find(([pattern]) => pattern.test(name.toLowerCase()))?.[1] ?? "other";

// One tool row: a call and its result, joined by their call id.
export interface ToolRow {
  id: string;
  name: string;
  kind: ToolKind;
  path?: string;
  line?: number;
  command?: string;
  text: string;
  input?: unknown;
  options?: { label: string; description?: string }[];
  result?: string;
  error?: boolean;
  pending?: boolean;
  at?: string;
}

export type ChatPart =
  | { kind: "user"; item: TranscriptItem }
  | { kind: "assistant"; item: TranscriptItem }
  | { kind: "tools"; rows: ToolRow[] };

export interface ChatTurn {
  parts: ChatPart[];
  // Paths its edit tools changed.
  edited: Set<string>;
}

// The transcript as turns, each starting at one of your messages, with consecutive tool calls in
// one group and each call's result folded into its row.
export function chatTurns(items: TranscriptItem[]): ChatTurn[] {
  const turns: ChatTurn[] = [],
    byCall = new Map<string, ToolRow>();
  let turn: ChatTurn | null = null;
  const current = () => {
    if (!turn) {
      turn = { parts: [], edited: new Set() };
      turns.push(turn);
    }
    return turn;
  };
  for (const item of items) {
    if (item.role === "user") {
      turn = { parts: [{ kind: "user", item }], edited: new Set() };
      turns.push(turn);
      continue;
    }
    if (item.role === "assistant") {
      if (item.text.trim()) current().parts.push({ kind: "assistant", item });
      continue;
    }
    const tool = item.tool;
    if (!tool) continue;
    const known = tool.callId ? byCall.get(tool.callId) : undefined;
    if (known) {
      if (tool.result !== undefined) known.result = tool.result;
      if (tool.error !== undefined) known.error = tool.error;
      if (tool.pending !== undefined) known.pending = tool.pending;
      known.path ??= tool.path;
      known.line ??= tool.line;
      continue;
    }
    const kind = toolKind(tool.name);
    const row: ToolRow = {
      id: item.id,
      name: tool.name,
      kind,
      path: tool.path ?? (kind === "edit" ? patchPath(tool.input) : undefined),
      line: tool.line,
      command: tool.command,
      text: item.text,
      input: tool.input,
      options: tool.options,
      result: tool.result,
      error: tool.error,
      pending: tool.pending,
      at: item.at,
    };
    if (tool.callId) byCall.set(tool.callId, row);
    const own = current(),
      last = own.parts.at(-1);
    if (last?.kind === "tools") last.rows.push(row);
    else own.parts.push({ kind: "tools", rows: [row] });
    if (row.kind === "edit" && row.path) own.edited.add(row.path);
  }
  return turns;
}

// An object's own fields, or none: recorded arguments and terminal reports are untyped.
export const fields = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};

// The question an ask tool put, from its recorded input: `question`, or the one question of a
// `questions` list. Several questions at once are summed up, not merged.
export function askQuestion(row: ToolRow): string {
  const input = fields(row.input),
    list = Array.isArray(input.questions) ? input.questions : [],
    first = fields(list[0]).question;
  if (typeof input.question === "string") return input.question;
  if (list.length === 1 && typeof first === "string") return first;
  if (list.length > 1) return `${list.length} questions`;
  return row.text.split("\n")[0] ?? "";
}

// A recorded path as a path in this worktree; null when it points outside it.
export function worktreePath(path: string | undefined, root: string): string | null {
  if (!path) return null;
  let relative = path;
  if (path.startsWith("/")) {
    if (!path.startsWith(`${root}/`)) return null;
    relative = path.slice(root.length + 1);
  }
  relative = relative.replace(/^\.\//, "");
  if (!relative || relative.split("/").some((part) => part === ".." || part === "")) return null;
  return relative;
}

// What a tool row names: the question asked, the file, the command, else the first line of its
// arguments when they are plain text. Raw JSON arguments name nothing a person reads, so the row
// then names the tool itself; its output still opens from the row.
export function toolObject(row: ToolRow) {
  if (row.kind === "ask") return askQuestion(row);
  if (row.path) return baseName(row.path);
  if (row.command) return row.command.split("\n")[0];
  const text = row.text.trim();
  if (/^[[{]/.test(text)) return row.kind === "other" ? "" : row.name;
  return text.split("\n")[0] ?? "";
}

// What a finished run's output says at its right: tests failed or passed when it reports them
// ("3 failed", "42 passed", the last count it prints); other output says nothing there.
export function toolMeta(row: ToolRow): { text: string; tone: "blocked" | "working" } | null {
  if (row.error) return { text: "failed", tone: "blocked" };
  if (row.kind !== "run" || !row.result) return null;
  const count = (word: string) =>
    Number([...row.result.matchAll(new RegExp(`(\\d+) ${word}\\b`, "g"))].at(-1)?.[1] ?? 0);
  const failed = count("failed"),
    passed = count("passed");
  if (failed) return { text: `${failed} failed`, tone: "blocked" };
  if (passed) return { text: `${passed} passed`, tone: "working" };
  return null;
}

// What an agent's terminal title says it is doing, without the marks harnesses put first:
// spinners, OMP's "π >" / "π !", Claude's "✳", Codex's "[ ! ] Action Required |".
export function titleActivity(title: string) {
  return title
    .replace(/^(?:\s|[\u2800-\u28ff✳✻✽✶✢·•*π>!]|\[ [.!] \]|Action Required \|)+/u, "")
    .split("\n")[0]
    .trim();
}

export interface Counts {
  added: number;
  removed: number;
}

// Lines one replacement changed: what differs between the common first and last lines.
function replaced(before: string, after: string): Counts {
  const a = textLines(before),
    b = textLines(after);
  let start = 0,
    end = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  )
    end++;
  return { added: b.length - start - end, removed: a.length - start - end };
}

// A patch in Codex's apply_patch form: its + and - lines. A deleted file's lines aren't listed.
function patchCounts(patch: string): Counts | null {
  if (/^\*\*\* Delete File: /m.test(patch)) return null;
  const counts = { added: 0, removed: 0 };
  for (const line of patch.split("\n")) {
    if (line.startsWith("***")) continue;
    if (line.startsWith("+")) counts.added++;
    else if (line.startsWith("-")) counts.removed++;
  }
  return counts;
}

// An OMP hashline edit: a replaced range removes its lines, a body adds its `+` lines. Block,
// register and file operations don't say how many lines they touch, so the edit counts nothing.
function hashlineCounts(patch: string): Counts | null {
  const counts = { added: 0, removed: 0 };
  let body = false;
  for (const line of patch.split("\n")) {
    const range = /^(PUT|CUT) (\d+)\.=(\d+)(:?)$/.exec(line);
    if (range) {
      counts.removed += Number(range[3]) - Number(range[2]) + 1;
      body = range[1] === "PUT" && range[4] === ":";
    } else if (/^PUT [<>](\d+|\$):$/.test(line)) body = true;
    else if (/^(PUT|CUT|REM|MV)\b/.test(line)) return null;
    else if (body && line.startsWith("+")) counts.added++;
  }
  return counts;
}

// What an edit call changed, from its own recorded arguments once it succeeded: a replacement's
// differing lines, a patch's lines, or a new file's lines. Null when they don't say.
export function editCounts(row: ToolRow): Counts | null {
  if (row.kind !== "edit" || row.result === undefined || row.error) return null;
  const input = row.input,
    args = fields(input),
    patch = typeof input === "string" ? input : typeof args.input === "string" ? args.input : null;
  if (patch !== null) {
    if (/^\*\*\* (Add|Update|Delete) File: /m.test(patch)) return patchCounts(patch);
    if (/^\[[^\]\n]+#[0-9A-Fa-f]{4}\]$/m.test(patch)) return hashlineCounts(patch);
    return null;
  }
  if (typeof args.old_string === "string" && typeof args.new_string === "string")
    return args.replace_all ? null : replaced(args.old_string, args.new_string);
  if (Array.isArray(args.edits)) {
    const each = args.edits.map((raw: unknown) => {
      const edit = fields(raw);
      return typeof edit.old_string === "string" &&
        typeof edit.new_string === "string" &&
        !edit.replace_all
        ? replaced(edit.old_string, edit.new_string)
        : null;
    });
    return each.every(Boolean)
      ? each.reduce(
          (sum, one) => ({ added: sum.added + one.added, removed: sum.removed + one.removed }),
          { added: 0, removed: 0 },
        )
      : null;
  }
  // A whole file written: all its lines are new only when the tool says it created the file.
  if (typeof args.content === "string" && /\bcreated\b/i.test(row.result))
    return { added: textLines(args.content).length, removed: 0 };
  return null;
}

// The one file an apply_patch call adds or updates, which its raw patch names.
function patchPath(input: unknown): string | undefined {
  const inner = fields(input).input,
    patch = typeof input === "string" ? input : typeof inner === "string" ? inner : "";
  const paths = [...patch.matchAll(/^\*\*\* (?:Add|Update) File: (.+)$/gm)].map(
    (match) => match[1],
  );
  return paths.length === 1 ? paths[0].trim() : undefined;
}

// What the agent's terminal reports it waits on (the raw terminal record's `report`):
// `kind` "question" or "permission" while blocked, and for some agents a line of text.
export interface Report {
  state?: string;
  kind?: string;
  msg?: string;
}

// A terminal record's report; agent-reported text is kept only when it is text.
export function reportOf(record: unknown): Report | null {
  const raw = fields(record),
    report = fields(raw.report ?? raw.status);
  const text = (key: string) => {
    const value = report[key];
    return typeof value === "string" ? value : undefined;
  };
  return Object.keys(report).length
    ? { state: text("state"), kind: text("kind"), msg: text("msg") }
    : null;
}

// The question the agent waits on right now.
export interface Question {
  // Its ask call, or the reported text it came from: answers are kept per question.
  id: string;
  question: string;
  options: { label: string; description?: string }[];
  // Several questions at once, or several choices to tick: only its terminal takes those.
  multi: boolean;
}

// The question the agent waits on: only while its terminal reports a question. Its recorded
// ask call, the latest call with no result yet, gives the question and choices. Claude records
// its ask only once answered, so for Claude its report's text does, in the one shape measured
// for one single-choice question ("answer: Pick one (A · B · C)"); any other report text shows
// read only, for its terminal to answer.
export function liveQuestion(
  turns: ChatTurn[],
  report: Report | null,
  app: string | null,
): Question | null {
  if (report?.kind !== "question") return null;
  const tools = turns.at(-1)?.parts.at(-1),
    row = tools?.kind === "tools" ? tools.rows.at(-1) : null;
  if (row?.kind === "ask" && row.result === undefined) {
    const input = fields(row.input),
      list = Array.isArray(input.questions) ? input.questions.map(fields) : [],
      single = list.length === 1 ? list[0] : input;
    return {
      id: row.id,
      question: askQuestion(row),
      options: row.options ?? [],
      multi: list.length > 1 || single.multi === true || single.multiSelect === true,
    };
  }
  if (app !== "claude-code" || !report.msg) return null;
  const text = report.msg.replace(/^answer: /, ""),
    asked = report.msg.startsWith("answer: ") ? /^([^()\n]+) \(([^()\n]+)\)$/.exec(text) : null,
    labels = asked?.[2].split(" · ") ?? [],
    single = labels.length >= 2 && labels.every((label) => label.trim() && !label.includes("·"));
  return {
    id: `report:${report.msg}`,
    question: single ? asked[1] : text,
    options: single ? labels.map((label) => ({ label })) : [],
    multi: !single,
  };
}

// A model id as people say it: "claude-opus-5-5-20260101" → "Opus 5.5"; others as recorded.
export function modelLabel(model: string) {
  const id = model.slice(model.lastIndexOf("/") + 1),
    family = /^claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d{1,2}))?(?!\d)/.exec(id),
    legacy = /^claude-(\d+)(?:-(\d))?-(opus|sonnet|haiku)/.exec(id);
  const named = (name: string, major: string, minor?: string) =>
    `${name[0].toUpperCase()}${name.slice(1)} ${major}${minor ? `.${minor}` : ""}`;
  if (family) return named(family[1], family[2], family[3]);
  if (legacy) return named(legacy[3], legacy[1], legacy[2]);
  return id;
}

// An effort or thinking level as a word: "high" → "High", "xhigh" → "Extra high".
export function effortLabel(effort: string) {
  if (effort === "xhigh") return "Extra high";
  return `${effort[0]?.toUpperCase() ?? ""}${effort.slice(1)}`;
}
