import { getJSON, type PromptKind, type ReviewPrompts } from "./api";
import { ask, toast } from "./store";

export const DEFAULT_PROMPT = "default";

export const loadPrompts = () => getJSON<ReviewPrompts[]>("/api/prompts");

/** Run with the review prompt variant to use: at once when there is only the default, else after asking which. */
export async function pickPrompt(kind: PromptKind, what: string, run: (variant: string) => void) {
  let names = [DEFAULT_PROMPT];
  try {
    names = (await loadPrompts()).find((p) => p.kind === kind)?.variants.map((v) => v.name) ?? names;
  } catch (e) {
    toast(`Could not load the review prompts, so the default is used: ${(e as Error).message}`, true);
  }
  if (names.length < 2) return run(DEFAULT_PROMPT);
  ask({ title: `Review ${what}`, body: "Which prompt should the review start with?", choices: names, confirm: "Review", run: (name) => run(name ?? DEFAULT_PROMPT) });
}
