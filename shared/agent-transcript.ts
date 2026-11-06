import { exec as herdrExec } from "herdr";

export type TranscriptItem = {
  id: string;
  role: "user" | "assistant" | "tool";
  text: string;
  at?: string;
  tool?: {
    name: string;
    path?: string;
    line?: number;
    command?: string;
    result?: string;
    error?: boolean;
    options?: { label: string; description?: string }[];
    input?: unknown;
    callId?: string;
    pending?: boolean;
  };
};

export type TranscriptSnapshot = {
  items: TranscriptItem[];
  source: string | null;
  truncated: boolean;
  model?: string;
  effort?: string;
  tokens?: number;
  error?: string;
  provenance?: "labelled" | "last-recorded";
  warning?: string;
};

type RecordValue = Record<string, unknown>;
type Terminal = {
  address: string;
  app?: string | null;
  labels?: Record<string, string>;
  [key: string]: unknown;
};
export type TranscriptLoadOptions = {
  on?: string | null;
  // Records must come from the selected worktree on `on`, not another machine's cache.
  recordedTurns?: {
    agent: "pi" | "omp" | "claude-code" | "codex";
    session: string;
    terminal?: string;
    startedAt: string;
    status: string;
  }[];
};
type TranscriptExec = (
  command: string,
  args: string[],
  options: { on?: string | null },
) => Promise<{ code: number; stdout: string; stderr: string }>;

const MAX_ITEMS = 500;
const MAX_TEXT = 32_768;
const READ_BLOCK = 65_536;
const READ_BLOCKS = 32;

function object(value: unknown): RecordValue {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as RecordValue)
    : {};
}
function string(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}
function timestamp(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) {
    const date = new Date(value);
    if (Number.isFinite(date.getTime())) return date.toISOString();
  }
  return undefined;
}
function textContent(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value
    .map((part) => object(part))
    .filter(
      (part) => part.type === "text" || part.type === "input_text" || part.type === "output_text",
    )
    .map((part) => string(part.text) ?? "")
    .join("\n");
}
function argumentsObject(value: unknown): RecordValue {
  if (typeof value !== "string") return object(value);
  try {
    return object(JSON.parse(value));
  } catch {
    return {};
  }
}
function hashlineEditPath(name: string, input: unknown): string | undefined {
  if (
    typeof input !== "string" ||
    !/(?:^|\.)edit$/i.test(name) ||
    !/^\*\*\* Begin Patch\r?\n/.test(input)
  )
    return undefined;
  let path: string | undefined;
  for (const match of input.matchAll(/^\[([^#\r\n]+)#[0-9A-Fa-f]{4}\]\r?$/gm)) {
    if (path !== undefined && path !== match[1]) return undefined;
    path = match[1];
  }
  return path;
}
function toolMetadata(name: string, value: unknown): NonNullable<TranscriptItem["tool"]> {
  const args = argumentsObject(value);
  const rawPath =
    string(args.file_path) ??
    string(args.path) ??
    string(args.filePath) ??
    hashlineEditPath(name, args.input);
  const isRead = /(?:^|\.)(?:read|read_file)$/i.test(name);
  // OMP read selectors carry an actual source line, not an inferred diagnostic location.
  const selector = isRead ? rawPath?.match(/^(.*):(\d+)(?:[-+].*)?(?::raw)?$/) : undefined;
  const line =
    args.line ??
    args.start_line ??
    (isRead ? args.offset : undefined) ??
    (selector ? Number(selector[2]) : undefined);
  const questions = Array.isArray(args.questions) ? args.questions : [];
  const rawOptions =
    args.options ?? (questions.length === 1 ? object(questions[0]).options : undefined);
  const options = Array.isArray(rawOptions)
    ? rawOptions.flatMap((value) => {
        const option = object(value);
        return typeof option.label === "string"
          ? [
              {
                label: option.label,
                ...(typeof option.description === "string"
                  ? { description: option.description }
                  : {}),
              },
            ]
          : [];
      })
    : [];
  return {
    name,
    ...(rawPath ? { path: selector?.[1] ?? rawPath } : {}),
    ...(typeof line === "number" && Number.isSafeInteger(line) && line > 0 ? { line } : {}),
    ...(typeof args.command === "string" ? { command: args.command } : {}),
    ...(typeof args.cmd === "string" ? { command: args.cmd } : {}),
    ...(options.length ? { options } : {}),
  };
}
function stableId(record: RecordValue): string {
  const explicit = string(record.uuid) ?? string(record.id) ?? string(object(record.payload).id);
  if (explicit) return explicit;
  // Content identity stays stable when a bounded window shifts between refreshes.
  const value = JSON.stringify(record);
  let hash = 2166136261;
  for (let index = 0; index < value.length; index++) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 16777619);
  }
  return `record-${(hash >>> 0).toString(16)}`;
}

/** Pure JSONL normalization. Tool output is untrusted text, never markup or executable code. */
export function parseAgentTranscript(
  jsonl: string,
  options: { source?: string | null; truncated?: boolean; leaf?: string | null } = {},
): TranscriptSnapshot {
  const snapshot: TranscriptSnapshot = {
    items: [],
    source: options.source ?? null,
    truncated: options.truncated ?? false,
  };
  const records: RecordValue[] = [];
  const lines = jsonl.split("\n");
  let malformed = 0;
  for (let index = 0; index < lines.length; index++) {
    if (!lines[index].trim()) continue;
    try {
      const parsed: unknown = JSON.parse(lines[index]);
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) malformed++;
      else records.push(parsed as RecordValue);
    } catch {
      if (index === lines.length - 1 && !jsonl.endsWith("\n")) snapshot.truncated = true;
      else malformed++;
    }
  }
  if (malformed) snapshot.error = `${malformed} malformed transcript record(s) skipped.`;

  let selected = records;
  const tree = records.filter(
    (record): record is RecordValue & { id: string } =>
      typeof record.id === "string" && "parentId" in record,
  );
  if (tree.length) {
    const byId = new Map(tree.map((record) => [record.id, record]));
    const last = tree[tree.length - 1];
    const inferred = "activeLeafId" in last ? last.activeLeafId : last.id;
    let leaf = options.leaf !== undefined ? options.leaf : inferred;
    const branch: RecordValue[] = [];
    if (options.leaf === undefined) {
      snapshot.truncated = true;
      snapshot.error =
        snapshot.error ?? "Active branch is not labelled; showing only the last persisted branch.";
    }
    const seen = new Set<string>();
    while (typeof leaf === "string") {
      if (seen.has(leaf)) {
        snapshot.error = "Transcript branch contains a parent cycle.";
        break;
      }
      seen.add(leaf);
      const entry = byId.get(leaf);
      if (!entry) {
        snapshot.truncated = true;
        if (!options.truncated || branch.length === 0)
          snapshot.error = "The selected transcript branch is outside the available history.";
        break;
      }
      branch.push(entry);
      leaf = entry.parentId;
    }
    selected = branch.reverse();
  }

  const calls = new Map<string, NonNullable<TranscriptItem["tool"]>>();
  const ids = new Map<string, number>();
  function bounded(text: string): string {
    if (text.length <= MAX_TEXT) return text;
    snapshot.truncated = true;
    return text.slice(0, MAX_TEXT);
  }
  function append(item: TranscriptItem) {
    const count = ids.get(item.id) ?? 0;
    ids.set(item.id, count + 1);
    if (count) item.id += `:duplicate-${count}`;
    item.text = bounded(item.text);
    if (item.tool?.result !== undefined) item.tool.result = bounded(item.tool.result);
    if (item.tool?.command !== undefined) item.tool.command = bounded(item.tool.command);
    snapshot.items.push(item);
  }
  function call(id: string, name: string, args: unknown, at?: string, status?: unknown) {
    let input = args;
    if (typeof args === "string") {
      try {
        input = JSON.parse(args);
      } catch {}
    }
    const tool = {
      ...toolMetadata(name, args),
      callId: id,
      input,
      ...(status === "in_progress"
        ? { pending: true }
        : status === "completed" || status === "failed"
          ? { pending: false }
          : {}),
    };
    calls.set(id, tool);
    append({
      id,
      role: "tool",
      text: typeof args === "string" ? args : JSON.stringify(args ?? {}),
      at,
      tool,
    });
  }
  function result(
    id: string,
    callId: string,
    content: unknown,
    error: unknown,
    name?: string,
    at?: string,
  ) {
    const text = textContent(content);
    const tool = calls.get(callId) ?? { name: name ?? "tool" };
    tool.pending = false;
    append({
      id,
      role: "tool",
      text,
      at,
      tool: {
        ...tool,
        ...(callId ? { callId } : {}),
        result: text,
        ...(typeof error === "boolean" ? { error } : {}),
      },
    });
  }
  function message(record: RecordValue, value: RecordValue) {
    const id = stableId(record);
    const at = timestamp(record.timestamp ?? value.timestamp);
    if (value.role === "toolResult") {
      result(
        id,
        string(value.toolCallId) ?? "",
        value.content,
        value.isError,
        string(value.toolName),
        at,
      );
      return;
    }
    if (value.role !== "user" && value.role !== "assistant") return;
    const role = value.role;
    if (typeof value.model === "string") snapshot.model = value.model;
    if (typeof value.thinkingLevel === "string") snapshot.effort = value.thinkingLevel;
    if (typeof record.effort === "string") snapshot.effort = record.effort;
    if (typeof value.content === "string") {
      if (value.content) append({ id, role, text: value.content, at });
      return;
    }
    if (!Array.isArray(value.content)) return;
    value.content.forEach((raw, index) => {
      const part = object(raw);
      const partId = `${id}:${index}`;
      if (part.type === "text" || part.type === "input_text" || part.type === "output_text") {
        if (typeof part.text === "string" && part.text)
          append({ id: partId, role, text: part.text, at });
      } else if (part.type === "tool_use" || part.type === "toolCall") {
        call(
          string(part.id) ?? partId,
          string(part.name) ?? "tool",
          part.input ?? part.arguments,
          at,
          part.status,
        );
      } else if (part.type === "tool_result") {
        result(partId, string(part.tool_use_id) ?? "", part.content, part.is_error, undefined, at);
      }
    });
  }

  const canonicalMessages = new Map<string, number>();
  for (const record of selected) {
    const payload = object(record.payload);
    if (record.type !== "response_item" || payload.type !== "message") continue;
    const key = JSON.stringify([payload.role, textContent(payload.content)]);
    canonicalMessages.set(key, (canonicalMessages.get(key) ?? 0) + 1);
  }
  for (const record of selected) {
    const payload = object(record.payload);
    if (record.type === "model_change") {
      const model =
        string(record.modelId) ?? string(record.model) ?? string(object(record.model).id);
      if (model) snapshot.model = model;
    } else if (
      record.type === "thinking_level_change" &&
      typeof record.thinkingLevel === "string"
    ) {
      snapshot.effort = record.thinkingLevel;
    } else if (record.type === "turn_context") {
      if (typeof payload.model === "string") snapshot.model = payload.model;
      if (typeof payload.effort === "string") snapshot.effort = payload.effort;
    } else if (record.type === "response_item") {
      const id = stableId(record);
      const at = timestamp(record.timestamp);
      if (payload.type === "message") message(record, payload);
      else if (payload.type === "function_call" || payload.type === "custom_tool_call") {
        call(
          string(payload.call_id) ?? id,
          string(payload.name) ?? "tool",
          payload.arguments ?? payload.input,
          at,
          payload.status,
        );
      } else if (
        payload.type === "function_call_output" ||
        payload.type === "custom_tool_call_output"
      ) {
        result(
          `${id}:result`,
          string(payload.call_id) ?? "",
          payload.output,
          payload.is_error,
          undefined,
          at,
        );
      }
    } else if (record.type === "message" || record.type === "user" || record.type === "assistant") {
      message(record, object(record.message));
    } else if (
      record.type === "event_msg" &&
      (payload.type === "user_message" || payload.type === "agent_message")
    ) {
      const role = payload.type === "user_message" ? "user" : "assistant";
      const text = string(payload.message);
      const key = JSON.stringify([role, text]);
      const mirrors = canonicalMessages.get(key) ?? 0;
      if (mirrors) canonicalMessages.set(key, mirrors - 1);
      else if (text) append({ id: stableId(record), role, text, at: timestamp(record.timestamp) });
    }
  }
  if (snapshot.items.length > MAX_ITEMS) {
    snapshot.items = snapshot.items.slice(-MAX_ITEMS);
    snapshot.truncated = true;
  }
  return snapshot;
}

// Reads at most 2 MiB, even while a writer appends. dd operates on bytes, not JSON lines.
// No target-side Node/Python/jq dependency; arguments never enter shell source.
const READ_SCRIPT = `
path=$1
case "$path" in '~/'*) path="$HOME/\${path#'~/'}";; esac
[ -f "$path" ] || { printf '%s\\n' 'Transcript file is absent or not a regular file.' >&2; exit 2; }
[ -r "$path" ] || { printf '%s\\n' 'Transcript file is not readable.' >&2; exit 3; }
size=$(wc -c < "$path") || exit 3
blocks=$(( (size + ${READ_BLOCK - 1}) / ${READ_BLOCK} ))
skip=$(( blocks > ${READ_BLOCKS} ? blocks - ${READ_BLOCKS} : 0 ))
printf '%s\\n%s\\n' "$size" "$((skip * ${READ_BLOCK}))"
dd if="$path" bs=${READ_BLOCK} skip="$skip" count=${READ_BLOCKS} 2>/dev/null
`;

// Exact UUID filenames only; fixed depth excludes subagent/artifact trees. Two matches are ambiguous.
const RESOLVE_RECORDED_SCRIPT = `
id=$1
agent=$2
found=
case "$agent" in
  omp) set -- "$HOME"/.omp/agent/sessions/*/*_"$id".jsonl;;
  pi) set -- "$HOME"/.pi/agent/sessions/*/*_"$id".jsonl;;
  claude-code) set -- "$HOME"/.claude/projects/*/"$id".jsonl;;
  codex) set -- "$HOME"/.codex/sessions/*/*/*/*-"$id".jsonl "$HOME"/.codex/archived_sessions/*-"$id".jsonl;;
  *) exit 2;;
esac
for file do
  [ -f "$file" ] || continue
  [ -z "$found" ] || exit 4
  found=$file
done
[ -n "$found" ] || exit 2
printf '%s\\0' "$found"
dd if="$found" bs=${READ_BLOCK} count=4 2>/dev/null
`;

async function recordedTranscript(
  terminal: Terminal,
  options: TranscriptLoadOptions,
  machine: string | null,
  exec: TranscriptExec,
): Promise<TranscriptSnapshot> {
  const absent: TranscriptSnapshot = {
    items: [],
    source: null,
    truncated: false,
    error: "No transcript path is labelled for this terminal.",
  };
  const localAddress = terminal.address.split("/").at(-1);
  const agent = terminal.app === "claude" ? "claude-code" : terminal.app;
  const candidates = (options.recordedTurns ?? [])
    .filter(
      (turn) =>
        (turn.terminal === terminal.address || turn.terminal === localAddress) &&
        Number.isFinite(Date.parse(turn.startedAt)) &&
        (typeof terminal.created_ms !== "number" ||
          Date.parse(turn.startedAt) >= terminal.created_ms),
    )
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  if (!candidates.length) return absent;
  const latest = candidates[0];
  if (
    candidates.some(
      (turn) =>
        Date.parse(turn.startedAt) === Date.parse(latest.startedAt) &&
        (turn.session !== latest.session || turn.agent !== latest.agent),
    )
  )
    return { ...absent, error: "Recorded terminal session identity is ambiguous." };
  if (agent && latest.agent !== agent)
    return { ...absent, error: "The last recorded provider does not match the selected terminal." };
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(latest.session))
    return { ...absent, error: "The last recorded session needs an exact path label." };
  const resolved = await exec(
    "sh",
    ["-c", RESOLVE_RECORDED_SCRIPT, "herdr-recorded-transcript", latest.session, latest.agent],
    { on: machine },
  );
  if (resolved.code !== 0)
    return {
      ...absent,
      error:
        resolved.code === 4
          ? "Multiple transcript paths match the recorded session."
          : "The recorded session was not found in its standard provider root; an exact path label is required.",
    };
  const separator = resolved.stdout.indexOf("\0");
  if (separator < 1)
    return { ...absent, error: "Recorded transcript resolver returned an invalid response." };
  const path = resolved.stdout.slice(0, separator);
  let matchedHeader = false;
  for (const line of resolved.stdout.slice(separator + 1).split("\n")) {
    try {
      const header = object(JSON.parse(line));
      if (
        (latest.agent === "claude-code" && header.sessionId === latest.session) ||
        (header.type === "session" && header.id === latest.session) ||
        (header.type === "session_meta" && object(header.payload).id === latest.session)
      )
        matchedHeader = true;
    } catch {
      // The bounded header sample can end inside a message, never inside an accepted identity.
    }
  }
  if (!matchedHeader)
    return { ...absent, error: "The recorded transcript header does not confirm its session ID." };
  const snapshot = await readAgentTranscript(
    {
      ...terminal,
      labels: { "frantss.session": path },
    },
    { on: machine },
    exec,
  );
  return {
    ...snapshot,
    provenance: "last-recorded",
    warning:
      "From the last recorded session of this terminal; its current session is not verified.",
  };
}

/** Isolated transport for the native loader and read-only smoke harnesses. */
export async function readAgentTranscript(
  terminal: Terminal,
  options: TranscriptLoadOptions = {},
  exec: TranscriptExec,
): Promise<TranscriptSnapshot> {
  let source = terminal.labels?.["frantss.session"] || null;
  const empty = (error: string): TranscriptSnapshot => ({
    items: [],
    source,
    truncated: false,
    error,
  });
  const addressMachine = terminal.address.includes("/") ? terminal.address.split("/")[0] : null;
  let machine = addressMachine ?? options.on ?? null;
  if (addressMachine && options.on && options.on !== addressMachine)
    return empty("Transcript machine does not match the selected terminal.");
  if (!source) {
    try {
      return await recordedTranscript(terminal, options, machine, exec);
    } catch {
      return empty("The recorded transcript machine or reader is unavailable.");
    }
  }
  // hc machine-qualified file paths remain qualified in source, but exec takes the path on that host.
  let path = source;
  const qualified = source.match(/^([^/:]+):(?=\/|~\/)(.*)$/);
  if (qualified) {
    if (machine && machine !== qualified[1])
      return empty("Transcript path belongs to another machine.");
    if (!machine)
      return empty("A machine-qualified transcript requires a matching remote terminal.");
    machine = qualified[1];
    path = qualified[2];
  }
  if (!path.startsWith("/") && !path.startsWith("~/"))
    return empty("Transcript path must be absolute or home-relative.");
  if (machine && !qualified) source = `${machine}:${path}`;
  try {
    const read = await exec("sh", ["-c", READ_SCRIPT, "herdr-transcript", path], { on: machine });
    if (read.code !== 0) return empty("Could not read the labelled transcript file.");
    const envelope = /^(\s*\d+)\n(\d+)\n/.exec(read.stdout);
    if (!envelope) return empty("Transcript reader returned an invalid response.");
    const size = Number(envelope[1]);
    const offset = Number(envelope[2]);
    let jsonl = read.stdout.slice(envelope[0].length);
    if (offset > 0) {
      const newline = jsonl.indexOf("\n");
      jsonl = newline < 0 ? "" : jsonl.slice(newline + 1);
    }
    const rawLeaf = terminal.labels?.["frantss.session.leaf"];
    return {
      ...parseAgentTranscript(jsonl, {
        source,
        truncated: offset > 0 || size > READ_BLOCK * READ_BLOCKS,
        ...(rawLeaf ? { leaf: rawLeaf === "null" ? null : rawLeaf } : {}),
      }),
      provenance: "labelled",
    };
  } catch {
    return empty("The transcript machine or reader is unavailable.");
  }
}

export async function loadAgentTranscript(
  terminal: Terminal,
  options: TranscriptLoadOptions = {},
): Promise<TranscriptSnapshot> {
  return readAgentTranscript(terminal, options, herdrExec);
}
