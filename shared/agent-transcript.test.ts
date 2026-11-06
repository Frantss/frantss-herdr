import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, writeFile, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";
import type * as TranscriptAPI from "./agent-transcript.ts";

type API = typeof TranscriptAPI;
const run = promisify(execFile);
const jsonl = (...records: unknown[]) =>
  records.map((record) => JSON.stringify(record)).join("\n") + "\n";

async function harness(
  exec: Parameters<API["readAgentTranscript"]>[2] = async () => {
    throw new Error("Unexpected transport");
  },
) {
  const context = vm.createContext({});
  const module = new vm.SourceTextModule(
    stripTypeScriptTypes(await readFile(new URL("agent-transcript.ts", import.meta.url), "utf8")),
    { context },
  );
  await module.link((specifier) => {
    assert.equal(specifier, "herdr");
    return new vm.SyntheticModule(
      ["exec"],
      function () {
        this.setExport("exec", exec);
      },
      { context },
    );
  });
  await module.evaluate();
  return module.namespace as API;
}

const localExec: Parameters<API["readAgentTranscript"]>[2] = async (command, args, options) => {
  assert.equal(options.on, null);
  try {
    const result = await run(command, args, { maxBuffer: 3 * 1024 * 1024 });
    return { code: 0, ...result };
  } catch (error) {
    const result = error as { code: number; stdout: string; stderr: string };
    return { code: result.code, stdout: result.stdout, stderr: result.stderr };
  }
};

const branchFixture = () => [
  { type: "session", id: "session", version: 3 },
  { type: "model_change", id: "m", parentId: null, model: "provider/model" },
  { type: "thinking_level_change", id: "e", parentId: "m", thinkingLevel: "medium" },
  {
    type: "message",
    id: "u",
    parentId: "e",
    message: { role: "user", content: "Question\nsecond line" },
  },
  {
    type: "message",
    id: "abandoned",
    parentId: "u",
    message: { role: "assistant", content: "Old branch" },
  },
  {
    type: "message",
    id: "a",
    parentId: "u",
    timestamp: "2026-01-01T00:00:00Z",
    message: {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "Private reasoning is not chat text" },
        { type: "text", text: "Checking" },
        { type: "toolCall", id: "call-1", name: "read", arguments: { path: "src/a.ts:12-18" } },
      ],
    },
  },
  {
    type: "message",
    id: "r",
    parentId: "a",
    message: {
      role: "toolResult",
      toolCallId: "call-1",
      toolName: "read",
      isError: true,
      content: [{ type: "text", text: "<script>untrusted()</script>\nNo file" }],
    },
  },
  { type: "model_usage", id: "late", parentId: "abandoned", activeLeafId: "r" },
];

test("OMP follows active parents, associates tool results, and preserves real multiline text", async () => {
  const { parseAgentTranscript } = await harness();
  const snapshot = parseAgentTranscript(jsonl(...branchFixture()), { leaf: "r" });
  assert.deepEqual(
    Array.from(snapshot.items, (item) => [item.id, item.role, item.text]),
    [
      ["u", "user", "Question\nsecond line"],
      ["a:1", "assistant", "Checking"],
      ["call-1", "tool", '{"path":"src/a.ts:12-18"}'],
      ["r", "tool", "<script>untrusted()</script>\nNo file"],
    ],
  );
  assert.equal(snapshot.items[3].tool?.name, "read");
  assert.equal(snapshot.items[3].tool?.path, "src/a.ts");
  assert.equal(snapshot.items[3].tool?.line, 12);
  assert.equal(snapshot.items[3].tool?.error, true);
  assert.equal(snapshot.items[3].tool?.result, snapshot.items[3].text);
  assert.equal(snapshot.model, "provider/model");
  assert.equal(snapshot.effort, "medium");
  assert.equal(snapshot.tokens, undefined);
  assert.equal(snapshot.truncated, false);
  assert.equal(snapshot.error, undefined);
  const uncertain = parseAgentTranscript(jsonl(...branchFixture()));
  assert.equal(
    uncertain.items.some((item) => item.id === "abandoned"),
    false,
  );
  assert.equal(uncertain.truncated, true);
  assert.match(uncertain.error!, /branch/i);
});

test("OMP hashline edits link a single actual file without guessing multi-file targets", async () => {
  const { parseAgentTranscript } = await harness();
  const call = (id: string, input: string, name = "functions.edit") => ({
    type: "toolCall",
    id,
    name,
    arguments: { input },
  });
  const snapshot = parseAgentTranscript(
    jsonl(
      { type: "session", id: "session", version: 3 },
      {
        type: "message",
        id: "a",
        parentId: null,
        message: {
          role: "assistant",
          content: [
            call(
              "edit-source",
              "*** Begin Patch\n[src/main.ts#9B62]\nPUT 2.=2:\n+  return `Welcome, ${name}!`;\n*** End Patch",
            ),
            call(
              "edit-colon",
              "*** Begin Patch\n[notes:2026#ABCD]\nPUT 1.=1:\n+Updated\n*** End Patch",
              "edit",
            ),
            call(
              "edit-multiple",
              "*** Begin Patch\n[src/one.ts#ABCD]\nPUT 1.=1:\n+One\n[src/two.ts#1234]\nPUT 1.=1:\n+Two\n*** End Patch",
            ),
          ],
        },
      },
      {
        type: "message",
        id: "r",
        parentId: "a",
        message: {
          role: "toolResult",
          toolCallId: "edit-source",
          toolName: "functions.edit",
          content: [{ type: "text", text: "Updated src/main.ts" }],
        },
      },
    ),
    { leaf: "r" },
  );
  assert.deepEqual(
    Array.from(snapshot.items, (item) => [item.id, item.tool?.path, item.tool?.line]),
    [
      ["edit-source", "src/main.ts", undefined],
      ["edit-colon", "notes:2026", undefined],
      ["edit-multiple", undefined, undefined],
      ["r", "src/main.ts", undefined],
    ],
  );
});

test("Pi supports modelId, null root selection, missing ancestors, and parent cycles", async () => {
  const { parseAgentTranscript } = await harness();
  const rows = [
    { type: "model_change", id: "m", parentId: null, modelId: "pi-model" },
    {
      type: "message",
      id: "u",
      parentId: "m",
      message: { role: "user", content: [{ type: "text", text: "Hello" }] },
    },
  ];
  assert.equal(parseAgentTranscript(jsonl(...rows), { leaf: "u" }).model, "pi-model");
  assert.equal(parseAgentTranscript(jsonl(...rows), { leaf: null }).items.length, 0);
  const missing = parseAgentTranscript(jsonl(rows[1]), { leaf: "u", truncated: true });
  assert.equal(missing.items[0].text, "Hello");
  assert.equal(missing.truncated, true);
  const unavailable = parseAgentTranscript(jsonl(...rows), { leaf: "not-here" });
  assert.equal(unavailable.items.length, 0);
  assert.match(unavailable.error!, /branch/);
  const cycle = parseAgentTranscript(jsonl({ ...rows[1], parentId: "u" }), { leaf: "u" });
  assert.match(cycle.error!, /cycle/);
});

test("Claude separates tool result blocks from users and never turns titles or thinking into messages", async () => {
  const { parseAgentTranscript } = await harness();
  const snapshot = parseAgentTranscript(
    jsonl(
      { type: "summary", summary: "Not an assistant reply" },
      { type: "user", uuid: "cu", message: { role: "user", content: "Inspect the file" } },
      {
        type: "assistant",
        uuid: "ca",
        message: {
          role: "assistant",
          model: "claude-model",
          content: [
            { type: "text", text: "I will read it." },
            {
              type: "tool_use",
              id: "ct",
              name: "Read",
              input: { file_path: "/repo/file.ts", offset: 9 },
            },
          ],
        },
      },
      {
        type: "user",
        uuid: "cr",
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "ct",
              is_error: false,
              content: [{ type: "text", text: "a\nb" }],
            },
          ],
        },
      },
    ),
  );
  assert.deepEqual(
    Array.from(snapshot.items, (item) => item.role),
    ["user", "assistant", "tool", "tool"],
  );
  assert.equal(snapshot.items[3].tool?.path, "/repo/file.ts");
  assert.equal(snapshot.items[3].tool?.line, 9);
  assert.equal(snapshot.items[3].text, "a\nb");
  assert.equal(snapshot.model, "claude-model");
  assert.equal(snapshot.effort, undefined);
});

test("Codex deduplicates event mirrors and supports functions, custom tools, and measured source fields", async () => {
  const { parseAgentTranscript } = await harness();
  const snapshot = parseAgentTranscript(
    jsonl(
      { type: "turn_context", payload: { model: "codex-model", effort: "high" } },
      { type: "event_msg", payload: { type: "user_message", message: "Run a command" } },
      {
        type: "response_item",
        payload: {
          type: "message",
          id: "cxu",
          role: "user",
          content: [{ type: "input_text", text: "Run a command" }],
        },
      },
      {
        type: "response_item",
        payload: {
          type: "function_call",
          call_id: "cx1",
          name: "exec_command",
          arguments: '{"cmd":"printf ok"}',
        },
      },
      {
        type: "response_item",
        payload: { type: "function_call_output", call_id: "cx1", output: "ok" },
      },
      {
        type: "response_item",
        payload: {
          type: "custom_tool_call",
          call_id: "cx2",
          name: "apply_patch",
          input: "*** Begin Patch\n*** End Patch",
        },
      },
      {
        type: "response_item",
        payload: { type: "custom_tool_call_output", call_id: "cx2", output: "patched" },
      },
      { type: "event_msg", payload: { type: "agent_message", message: "Complete" } },
      {
        type: "response_item",
        payload: {
          type: "message",
          id: "cxa",
          role: "assistant",
          content: [{ type: "output_text", text: "Complete" }],
        },
      },
    ),
  );
  assert.deepEqual(
    Array.from(snapshot.items, (item) => item.role),
    ["user", "tool", "tool", "tool", "tool", "assistant"],
  );
  assert.equal(snapshot.items[2].tool?.command, "printf ok");
  assert.equal(snapshot.items[2].tool?.name, "exec_command");
  assert.equal(snapshot.items[4].tool?.name, "apply_patch");
  assert.equal(snapshot.model, "codex-model");
  assert.equal(snapshot.effort, "high");
  assert.equal(snapshot.tokens, undefined);
  const events = parseAgentTranscript(
    jsonl(
      { type: "event_msg", payload: { type: "user_message", message: "Legacy question" } },
      { type: "event_msg", payload: { type: "agent_message", message: "Legacy answer" } },
    ),
  );
  assert.deepEqual(
    Array.from(events.items, (item) => item.text),
    ["Legacy question", "Legacy answer"],
  );
});

test("malformed complete records are errors; a partial trailing JSONL record is only truncation", async () => {
  const { parseAgentTranscript } = await harness();
  const row = { type: "user", uuid: "ok", message: { role: "user", content: "Kept" } };
  const partial = parseAgentTranscript(jsonl(row) + '{"type":"assistant"');
  assert.equal(partial.items[0].text, "Kept");
  assert.equal(partial.truncated, true);
  assert.equal(partial.error, undefined);
  const malformed = parseAgentTranscript(jsonl(row) + "private malformed bytes\n");
  assert.equal(malformed.items[0].text, "Kept");
  assert.match(malformed.error!, /1 malformed/);
  assert.equal(malformed.error!.includes("private"), false);
  assert.equal(parseAgentTranscript(JSON.stringify(row)).items[0].id, "ok");
});

test("item and text bounds are explicit, and fallback IDs survive shifted windows", async () => {
  const { parseAgentTranscript } = await harness();
  const rows = Array.from({ length: 502 }, (_, index) => ({
    type: "user",
    uuid: `u${index}`,
    message: { role: "user", content: index === 501 ? "x".repeat(40_000) : `${index}` },
  }));
  const snapshot = parseAgentTranscript(jsonl(...rows));
  assert.equal(snapshot.items[0].id, "u2");
  assert.equal(snapshot.items.at(-1)?.text.length, 32_768);
  assert.equal(snapshot.truncated, true);
  const noId = {
    type: "response_item",
    timestamp: "2026-01-01",
    payload: {
      type: "message",
      role: "assistant",
      content: [{ type: "output_text", text: "Stable" }],
    },
  };
  assert.equal(
    parseAgentTranscript(jsonl(noId)).items[0].id,
    parseAgentTranscript(jsonl(rows[0], noId)).items[1].id,
  );
});

test("remote transcript routing refuses mismatches without executing or falling back locally", async () => {
  let reads = 0;
  const { loadAgentTranscript } = await harness(async (_command, args, options) => {
    reads++;
    assert.equal(options.on, "vps");
    assert.equal(args.at(-1), "/sessions/real.jsonl");
    const body = jsonl({ type: "user", uuid: "u", message: { role: "user", content: "Remote" } });
    return { code: 0, stdout: `${body.length}\n0\n${body}`, stderr: "" };
  });
  const terminal = { address: "vps/t1", labels: { "frantss.session": "vps:/sessions/real.jsonl" } };
  const snapshot = await loadAgentTranscript(terminal);
  assert.equal(snapshot.source, "vps:/sessions/real.jsonl");
  assert.equal(snapshot.items[0].text, "Remote");
  assert.match((await loadAgentTranscript(terminal, { on: "other" })).error!, /machine/);
  assert.match(
    (await loadAgentTranscript({ address: "other/t1", labels: terminal.labels })).error!,
    /machine/,
  );
  assert.match(
    (await loadAgentTranscript({ address: "t1", labels: terminal.labels })).error!,
    /remote/,
  );
  assert.match((await loadAgentTranscript({ address: "t1" })).error!, /labelled/);
  assert.equal(reads, 1);
});

test("actual POSIX transport reads large JSONL as complete records without shell interpolation", async () => {
  const folder = await mkdtemp(join(tmpdir(), "herdr-transcript-"));
  try {
    const path = join(folder, "session ' $(printf unsafe).jsonl");
    const rows = Array.from({ length: 1200 }, (_, index) => ({
      type: "user",
      uuid: `row-${index}`,
      message: { role: "user", content: `${index}:` + "x".repeat(2000) },
    }));
    await writeFile(path, jsonl(...rows) + '{"type":"assistant"');
    const { loadAgentTranscript } = await harness(localExec);
    const snapshot = await loadAgentTranscript({
      address: "t1",
      labels: { "frantss.session": path },
    });
    assert.equal(snapshot.items[0].id, "row-700");
    assert.equal(snapshot.items.at(-1)?.id, "row-1199");
    assert.equal(snapshot.items.at(-1)?.text, "1199:" + "x".repeat(2000));
    assert.equal(snapshot.truncated, true);
    assert.equal(snapshot.error, undefined);
    assert.match(
      (
        await loadAgentTranscript({
          address: "t1",
          labels: { "frantss.session": join(folder, "missing") },
        })
      ).error!,
      /read/,
    );
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("choice metadata uses only recorded labels and keeps multi-question choices separate", async () => {
  const { parseAgentTranscript } = await harness();
  const snapshot = parseAgentTranscript(
    jsonl({
      type: "assistant",
      uuid: "choice",
      message: {
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: "ask1",
            name: "AskUserQuestion",
            input: {
              questions: [
                {
                  question: "Which?",
                  options: [{ label: "One", description: "First" }, { label: "Two" }],
                },
              ],
            },
          },
          {
            type: "tool_use",
            id: "ask2",
            name: "AskUserQuestion",
            input: {
              questions: [
                { options: [{ label: "Unrelated one" }] },
                { options: [{ label: "Unrelated two" }] },
              ],
            },
          },
        ],
      },
    }),
  );
  assert.equal(snapshot.items[0].tool?.options?.[0].label, "One");
  assert.equal(snapshot.items[0].tool?.options?.[0].description, "First");
  assert.equal(snapshot.items[0].tool?.options?.[1].label, "Two");
  assert.equal(snapshot.items[1].tool?.options, undefined);
});

test("recorded-turn migration resolves only the exact terminal/provider/UUID on the target machine", async () => {
  const home = await mkdtemp(join(tmpdir(), "herdr-recorded-transcript-"));
  const id = "11111111-2222-4333-8444-555555555555";
  const startedAt = "2026-01-02T00:00:00Z";
  try {
    const { loadAgentTranscript } = await harness(async (command, args, options) => {
      assert.equal(options.on, "fixture");
      try {
        const value = await run(command, args, {
          env: { ...process.env, HOME: home },
          maxBuffer: 3 * 1024 * 1024,
        });
        return { code: 0, ...value };
      } catch (error) {
        const value = error as { code: number; stdout: string; stderr: string };
        return { code: value.code, stdout: value.stdout, stderr: value.stderr };
      }
    });
    for (const [agent, relative] of [
      ["omp", `.omp/agent/sessions/project/date_${id}.jsonl`],
      ["pi", `.pi/agent/sessions/project/date_${id}.jsonl`],
      ["claude-code", `.claude/projects/project/${id}.jsonl`],
      ["codex", `.codex/sessions/2026/01/02/rollout-date-${id}.jsonl`],
    ] as const) {
      const path = join(home, relative);
      await mkdir(join(path, ".."), { recursive: true });
      const text = `Actual ${agent} fixture`;
      const message =
        agent === "codex"
          ? {
              type: "response_item",
              payload: { type: "message", role: "user", content: [{ type: "input_text", text }] },
            }
          : agent === "claude-code"
            ? { type: "user", uuid: "u", sessionId: id, message: { role: "user", content: text } }
            : {
                type: "message",
                id: "u",
                parentId: null,
                message: { role: "user", content: text },
              };
      const header =
        agent === "codex"
          ? { type: "session_meta", payload: { id } }
          : agent === "claude-code"
            ? message
            : { type: "session", version: 3, id };
      await writeFile(path, jsonl(...(agent === "claude-code" ? [message] : [header, message])));
      const turn = { terminal: "t7", session: id, agent, startedAt, status: "complete" };
      const terminal = { address: "fixture/t7", app: agent, created_ms: Date.parse("2026-01-01") };
      const options = { on: "fixture", recordedTurns: [turn] };
      const snapshot = await loadAgentTranscript(terminal, options);
      assert.equal(snapshot.items[0].text, `Actual ${agent} fixture`);
      assert.equal(snapshot.source, `fixture:${path}`);
      assert.equal(snapshot.provenance, "last-recorded");
      assert.match(snapshot.warning!, /current session is not verified/);
      const wrongTerminal = await loadAgentTranscript(
        { ...terminal, address: "fixture/t8" },
        options,
      );
      assert.equal(wrongTerminal.source, null);
      const stale = await loadAgentTranscript(
        { ...terminal, created_ms: Date.parse("2026-01-03") },
        options,
      );
      assert.equal(stale.source, null);
      const conflict = await loadAgentTranscript(terminal, {
        ...options,
        recordedTurns: [turn, { ...turn, session: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee" }],
      });
      assert.match(conflict.error!, /ambiguous/);
      const switchedProvider = await loadAgentTranscript(terminal, {
        ...options,
        recordedTurns: [
          turn,
          {
            ...turn,
            startedAt: "2026-01-03T00:00:00Z",
            agent: agent === "omp" ? "pi" : "omp",
          },
        ],
      });
      assert.equal(switchedProvider.source, null);
      assert.match(switchedProvider.error!, /provider/);
      await writeFile(
        path,
        jsonl({ ...header, id: "wrong", sessionId: "wrong", payload: { id: "wrong" } }),
      );
      assert.match((await loadAgentTranscript(terminal, options)).error!, /header/);
      await writeFile(path, jsonl(...(agent === "claude-code" ? [message] : [header, message])));
      if (agent === "omp") {
        const duplicate = join(home, `.omp/agent/sessions/other/date_${id}.jsonl`);
        await mkdir(join(duplicate, ".."), { recursive: true });
        await writeFile(duplicate, jsonl(header, message));
        assert.match((await loadAgentTranscript(terminal, options)).error!, /Multiple/);
        await rm(duplicate);
      }
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("structured questions preserve free-text and multi-question inputs without inventing pending state", async () => {
  const { parseAgentTranscript } = await harness();
  const input = {
    questions: [
      { id: "one", question: "First?", options: [{ label: "Yes" }, { label: "No" }] },
      { id: "two", question: "Details?", allowFreeText: true },
    ],
  };
  const rows = [
    {
      type: "response_item",
      payload: {
        type: "function_call",
        call_id: "q1",
        name: "request_user_input",
        arguments: JSON.stringify(input),
      },
    },
    {
      type: "response_item",
      payload: {
        type: "function_call",
        call_id: "q2",
        name: "request_user_input",
        status: "in_progress",
        arguments: JSON.stringify(input),
      },
    },
  ];
  const pending = parseAgentTranscript(jsonl(...rows));
  assert.equal(JSON.stringify(pending.items[0].tool?.input), JSON.stringify(input));
  assert.equal(pending.items[0].tool?.pending, undefined);
  assert.equal(pending.items[1].tool?.pending, true);
  const answered = parseAgentTranscript(
    jsonl(...rows, {
      type: "response_item",
      payload: { type: "function_call_output", call_id: "q2", output: "A real recorded answer" },
    }),
  );
  assert.equal(answered.items[1].tool?.pending, false);
  assert.equal(answered.items[2].tool?.callId, "q2");
  assert.equal(answered.items[2].tool?.pending, false);
  assert.equal(answered.items[2].text, "A real recorded answer");
});

test("Codex mirror suppression does not erase later repeated event-only messages", async () => {
  const { parseAgentTranscript } = await harness();
  const snapshot = parseAgentTranscript(
    jsonl(
      {
        type: "response_item",
        payload: {
          type: "message",
          id: "first",
          role: "user",
          content: [{ type: "input_text", text: "Again" }],
        },
      },
      {
        type: "event_msg",
        timestamp: "2026-01-01",
        payload: { type: "user_message", message: "Again" },
      },
      {
        type: "event_msg",
        timestamp: "2026-01-02",
        payload: { type: "user_message", message: "Again" },
      },
    ),
  );
  assert.deepEqual(
    Array.from(snapshot.items, (item) => item.text),
    ["Again", "Again"],
  );
  assert.equal(snapshot.items[1].at, "2026-01-02");
});
