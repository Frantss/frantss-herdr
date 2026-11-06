// Pure helpers for Chat: a recorded transcript as turns, tool calls joined with their results,
// what each tool row says, the question an ask tool put, and whether a recorded path lies in the
// worktree. No Herdr calls, so tests run them as is.
import type { AgentInfo } from "herdr";
import type { TranscriptItem } from "./agent-transcript.ts";
import { baseName } from "./code.ts";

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
    const row: ToolRow = {
      id: item.id,
      name: tool.name,
      kind: toolKind(tool.name),
      path: tool.path,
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

// The question an ask tool put, from its recorded input: `question`, or the one question of a
// `questions` list. Several questions at once are summed up, not merged.
export function askQuestion(row: ToolRow): string {
  const input = row.input as Record<string, unknown> | null;
  if (input && typeof input === "object") {
    if (typeof input.question === "string") return input.question;
    const list = Array.isArray(input.questions) ? input.questions : null;
    if (list?.length === 1 && typeof list[0]?.question === "string") return list[0].question;
    if (list && list.length > 1) return `${list.length} questions`;
  }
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

// What the row says at its right: a failure, or a run's last line of output.
export function toolMeta(row: ToolRow) {
  if (row.error) return { text: "failed", tone: "blocked" as const };
  if (row.kind === "run" && row.result) {
    const last = row.result.trim().split("\n").at(-1)?.trim() ?? "";
    return last
      ? { text: last.length > 28 ? `${last.slice(0, 27)}…` : last, tone: "dim" as const }
      : null;
  }
  return null;
}

// The ask the agent is waiting on: its last call is an ask the provider recorded as in progress,
// with no result, while the agent needs you. Anything less is not shown as a current question.
export function pendingAsk(turns: ChatTurn[], agent: AgentInfo): ToolRow | null {
  if (agent.status !== "blocked") return null;
  const parts = turns.at(-1)?.parts ?? [],
    tools = parts.at(-1);
  const row = tools?.kind === "tools" ? tools.rows.at(-1) : null;
  return row?.kind === "ask" && row.pending === true && row.result === undefined ? row : null;
}
