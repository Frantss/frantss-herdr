// The New agent composer's model and effort choices per harness, and the argv they make. Each
// choice is a launch flag the harness takes: Claude `--model` (its aliases) and `--effort`, Codex
// `-m` and `-c model_reasoning_effort=`, OMP `--model` and `--thinking`. Codex lists its models
// in its own cache; OMP's are the ones its config gives roles. Nothing chosen adds no flag, so the
// harness runs its own default. Pure: chat.ts reads the files these parse.
import type { Harness } from "./answer.ts";
import { fields, modelLabel } from "./conversation.ts";

export interface ModelChoice {
  value: string;
  label: string;
  // The efforts this model takes, when the harness lists them per model.
  efforts?: string[];
}

export interface LaunchChoices {
  models: ModelChoice[];
  efforts: string[];
  // What runs with nothing chosen, when the harness's config names it.
  defaultModel: string | null;
  defaultEffort: string | null;
}

export interface LaunchPick {
  model: string | null;
  effort: string | null;
}

// Claude Code's own model aliases, and the levels its `--effort` accepts.
export const CLAUDE_CHOICES: LaunchChoices = {
  models: [
    { value: "opus", label: "Opus" },
    { value: "sonnet", label: "Sonnet" },
    { value: "haiku", label: "Haiku" },
  ],
  efforts: ["low", "medium", "high", "xhigh", "max"],
  defaultModel: null,
  defaultEffort: null,
};

// OMP's thinking levels (`--thinking`).
const OMP_THINKING = ["off", "minimal", "low", "medium", "high", "xhigh"];

// The efforts a model takes: its own list, else the harness's.
export const effortsFor = (choices: LaunchChoices, model: string | null) =>
  choices.models.find((each) => each.value === (model ?? choices.defaultModel))?.efforts ??
  choices.efforts;

// Codex: its model cache (`models_cache.json`, the models it lists) and the top-level `model` and
// `model_reasoning_effort` of its config.
export function codexChoices(cache: string | null, config: string | null): LaunchChoices {
  let listed: unknown = [];
  try {
    listed = fields(JSON.parse(cache ?? "{}")).models;
  } catch {
    listed = [];
  }
  const models = (Array.isArray(listed) ? listed : []).flatMap((raw: unknown): ModelChoice[] => {
    const model = fields(raw),
      slug = model.slug,
      name = model.display_name,
      levels = Array.isArray(model.supported_reasoning_levels)
        ? model.supported_reasoning_levels
        : [];
    if (typeof slug !== "string" || model.visibility !== "list") return [];
    const efforts = levels.flatMap((level: unknown) => {
      const effort = fields(level).effort;
      return typeof effort === "string" ? [effort] : [];
    });
    return [
      {
        value: slug,
        label: typeof name === "string" ? name : slug,
        ...(efforts.length ? { efforts } : {}),
      },
    ];
  });
  const top = (config ?? "").split(/^\[/m)[0],
    setting = (key: string) => new RegExp(`^${key}\\s*=\\s*"([^"]+)"`, "m").exec(top)?.[1] ?? null;
  return {
    models,
    efforts: ["low", "medium", "high"],
    defaultModel: setting("model"),
    defaultEffort: setting("model_reasoning_effort"),
  };
}

// OMP: the models its config's `modelRoles` name ("provider/model" or "provider/model:level");
// the default role's model and level are what runs with nothing chosen.
export function ompChoices(config: string | null): LaunchChoices {
  const lines = (config ?? "").split("\n"),
    start = lines.findIndex((line) => /^modelRoles:\s*$/.test(line)),
    roles = new Map<string, { model: string; level: string | null }>();
  for (const line of start < 0 ? [] : lines.slice(start + 1)) {
    const role = /^\s+([\w-]+):\s*["']?([^"'\s]+)["']?\s*$/.exec(line);
    if (!role) break;
    const value = role[2],
      colon = value.lastIndexOf(":"),
      level = colon > 0 ? value.slice(colon + 1) : "";
    roles.set(
      role[1],
      OMP_THINKING.includes(level) || level === "max"
        ? { model: value.slice(0, colon), level }
        : { model: value, level: null },
    );
  }
  const models = [...new Set([...roles.values()].map((role) => role.model))];
  return {
    models: models.map((value) => ({ value, label: modelLabel(value) })),
    efforts: OMP_THINKING,
    defaultModel: roles.get("default")?.model ?? null,
    defaultEffort: roles.get("default")?.level ?? null,
  };
}

// The program's own argv with the chosen model and effort as this harness's flags, and the task
// as its initial prompt: each starts its session with it, so nothing is typed into a screen that
// may not be its composer yet (Codex's update selector takes Enter as "Update now"). Each reads
// everything after `--` as the prompt, so a task starting with "-" or "@" (OMP's file argument)
// stays words.
// Other programs get their own argv; their task is typed in once they start.
export function launchArgv(
  run: string[],
  harness: Harness | null,
  pick: LaunchPick,
  task: string,
): string[] {
  const { model, effort } = pick;
  if (harness === "claude")
    return [
      ...run,
      ...(model ? ["--model", model] : []),
      ...(effort ? ["--effort", effort] : []),
      "--",
      task,
    ];
  if (harness === "codex")
    return [
      ...run,
      ...(model ? ["-m", model] : []),
      ...(effort ? ["-c", `model_reasoning_effort=${effort}`] : []),
      "--",
      task,
    ];
  if (harness === "omp")
    return [
      ...run,
      ...(model ? ["--model", model] : []),
      ...(effort ? ["--thinking", effort] : []),
      "--",
      task,
    ];
  return run;
}

// A remembered pick that still names a model and effort the harness offers; the rest is dropped.
export function validPick(choices: LaunchChoices, pick: LaunchPick | null): LaunchPick {
  const model =
    pick?.model && choices.models.some((each) => each.value === pick.model) ? pick.model : null;
  const effort =
    pick?.effort && effortsFor(choices, model).includes(pick.effort) ? pick.effort : null;
  return { model, effort };
}
