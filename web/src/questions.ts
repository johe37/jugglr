import type { Action, PendingTool } from "./api";

export type Question = { question: string; header?: string; multiSelect?: boolean; options: { label: string; description?: string }[] };

/** The questions of an AskUserQuestion call, or null for any other tool. */
export function questionsOf(t: PendingTool | null | undefined): Question[] | null {
  const qs = t?.name === "AskUserQuestion" ? t.input.questions : null;
  return Array.isArray(qs) && qs.length ? (qs as Question[]) : null;
}

/**
 * The action that gives the chosen answers, one list of labels per question.
 * Listed options are typed as their numbers into Claude Code's dialog; free text goes as a reply,
 * which declines the dialog first, since typing into its Other row is not reliable.
 */
export function answerAction(agent: string, tool: PendingTool, qs: Question[], chosen: string[][]): Action {
  const picks = qs.map((q, i) => chosen[i].map((label) => q.options.findIndex((o) => o.label === label) + 1));
  if (picks.every((p) => p.length && p.every((n) => n > 0))) return { type: "answer", agent, pending_tool: tool, picks };
  const text = qs.map((q, i) => `${q.question} → ${chosen[i].join(", ") || "(no answer)"}`).join(" ");
  return { type: "reply", agent, text: `My answers: ${text}` };
}

/** The answers in an AskUserQuestion result, `"question"="answer", …`, by question. */
export function answersOf(result: string): Map<string, string> {
  return new Map([...result.matchAll(/"([^"]*)"="([^"]*)"/g)].map((m) => [m[1], m[2]]));
}
