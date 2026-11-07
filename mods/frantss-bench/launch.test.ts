import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import {
  CLAUDE_CHOICES,
  codexChoices,
  effortsFor,
  launchArgv,
  ompChoices,
  validPick,
} from "./launch.ts";

const cache = JSON.stringify({
  models: [
    {
      slug: "gpt-6.1-sol",
      display_name: "GPT-6.1-Sol",
      visibility: "list",
      supported_reasoning_levels: [{ effort: "low" }, { effort: "xhigh" }],
    },
    { slug: "codex-auto-review", display_name: "Codex Auto Review", visibility: "hide" },
  ],
});

test("Codex offers the models its cache lists, each with its own efforts, and its config's default", () => {
  const choices = codexChoices(
    cache,
    'model = "gpt-6.1-sol"\nmodel_reasoning_effort = "high"\n[profiles.x]\nmodel = "other"\n',
  );
  assert.deepEqual(choices.models, [
    { value: "gpt-6.1-sol", label: "GPT-6.1-Sol", efforts: ["low", "xhigh"] },
  ]);
  assert.equal(choices.defaultModel, "gpt-6.1-sol");
  assert.equal(choices.defaultEffort, "high");
  assert.deepEqual(effortsFor(choices, null), ["low", "xhigh"]);
  assert.deepEqual(codexChoices("not json", null).models, []);
});

test("OMP offers the models its roles name; the default role gives the default", () => {
  const choices = ompChoices(
    "modelRoles:\n  default: anthropic/claude-opus-5-5:medium\n  smol: openai-codex/gpt-6-luna:high\n  slow: anthropic/claude-opus-5-5:high\ncomposer:\n  shape: rail\n",
  );
  assert.deepEqual(
    choices.models.map((each) => each.value),
    ["anthropic/claude-opus-5-5", "openai-codex/gpt-6-luna"],
  );
  assert.equal(choices.models[0].label, "Opus 5.5");
  assert.equal(choices.defaultModel, "anthropic/claude-opus-5-5");
  assert.equal(choices.defaultEffort, "medium");
  assert.deepEqual(ompChoices(null).models, []);
});

test("choices become each harness's own flags, with the task as its prompt", () => {
  const pick = { model: "m", effort: "high" };
  assert.deepEqual(launchArgv(["claude"], "claude", pick, "fix it"), [
    "claude",
    "--model",
    "m",
    "--effort",
    "high",
    "--",
    "fix it",
  ]);
  assert.deepEqual(launchArgv(["codex"], "codex", pick, "-v please"), [
    "codex",
    "-m",
    "m",
    "-c",
    "model_reasoning_effort=high",
    "--",
    "-v please",
  ]);
  assert.deepEqual(launchArgv(["omp"], "omp", pick, "fix it"), [
    "omp",
    "--model",
    "m",
    "--thinking",
    "high",
    "--",
    "fix it",
  ]);
  // OMP reads "-x" as a flag and "@x" as a file to include; after `--` both stay the message.
  assert.deepEqual(launchArgv(["omp"], "omp", { model: null, effort: null }, "--yolo"), [
    "omp",
    "--",
    "--yolo",
  ]);
  assert.deepEqual(launchArgv(["omp"], "omp", { model: null, effort: null }, "@notes.md"), [
    "omp",
    "--",
    "@notes.md",
  ]);
  assert.deepEqual(launchArgv(["claude"], "claude", { model: null, effort: null }, "fix it"), [
    "claude",
    "--",
    "fix it",
  ]);
  // Another program gets its own argv; its task is typed in once it starts.
  assert.deepEqual(launchArgv(["pi"], null, pick, "fix it"), ["pi"]);
});

test("a remembered pick keeps only what the harness still offers", () => {
  assert.deepEqual(validPick(CLAUDE_CHOICES, { model: "opus", effort: "max" }), {
    model: "opus",
    effort: "max",
  });
  assert.deepEqual(validPick(CLAUDE_CHOICES, { model: "gone", effort: "loud" }), {
    model: null,
    effort: null,
  });
  const codex = codexChoices(cache, null);
  assert.deepEqual(validPick(codex, { model: "gpt-6.1-sol", effort: "medium" }), {
    model: "gpt-6.1-sol",
    effort: null,
  });
});
