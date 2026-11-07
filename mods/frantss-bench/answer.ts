// Answers typed into an agent's own terminal, per harness: the keys its question or permission
// prompt takes, as measured on Claude Code 2.1.318, Codex 0.166/0.167 and OMP 18.16 (each
// prompt's cursor starts on its first choice). Other agents' prompts aren't mapped, so they are
// answered in their terminal. Pure, so tests run it as is; chat.ts runs the steps with hc.

export type Harness = "claude" | "codex" | "omp";

// The harness behind an agent: what it reports, else its program.
export function harnessOf(app: string | null | undefined, program?: string | null): Harness | null {
  const kind = app || program || "";
  if (kind === "claude-code" || kind === "claude") return "claude";
  if (kind === "codex" || kind === "omp") return kind;
  return null;
}

export type Answer =
  | { kind: "option"; index: number }
  | { kind: "other"; text: string }
  | { kind: "skip" };

// Keys pressed at once (`hc keys`), or text typed into the prompt and entered (`hc send --force`,
// since a blocked terminal refuses plain sends).
export type Step = { keys: string[] } | { text: string };

const down = (count: number) => Array.from({ length: count }, () => "down");

// The steps that give `answer` to a question with `count` choices; null when this harness's
// prompt can't take it from here.
export function answerSteps(harness: Harness, answer: Answer, count: number): Step[] | null {
  if (answer.kind === "skip") return [{ keys: ["esc"] }];
  if (answer.kind === "option") {
    const index = answer.index;
    if (index < 0 || index >= count) return null;
    // Claude and Codex pick a choice by its number; OMP ignores numbers, so its cursor moves.
    if (harness !== "omp" && index < 9) return [{ keys: [String(index + 1)] }];
    return [{ keys: [...down(index), "enter"] }];
  }
  const text = answer.text.trim();
  if (!text) return null;
  // The free answer is the choice after the listed ones: Claude's "Type something.", Codex's
  // "None of the above" with its notes field (Tab), OMP's "Other" with its editor.
  if (harness === "claude")
    return count + 1 <= 9 ? [{ keys: [String(count + 1)] }, { text }] : null;
  if (harness === "codex") return [{ keys: [...down(count), "tab"] }, { text }];
  return [{ keys: [...down(count), "enter"] }, { text }];
}

// Approving or denying a permission prompt: its first choice approves; Esc cancels it, which
// ends Claude's and Codex's turn.
export function permissionSteps(harness: Harness, approve: boolean): Step[] {
  if (harness === "claude") return [{ keys: [approve ? "1" : "esc"] }];
  if (harness === "codex") return [{ keys: [approve ? "y" : "esc"] }];
  return [{ keys: [approve ? "enter" : "esc"] }];
}

// The hc arguments for one step on terminal `address`.
export const stepArgs = (address: string, step: Step) =>
  "keys" in step ? ["keys", address, ...step.keys] : ["send", "--force", address, step.text];
