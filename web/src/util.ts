import { keyLabels, type KeyLabels } from "./settings";
import { keyParts as parts, keyText as text } from "./keys";
import type { Agent, Status } from "./api";
import { createResource, createSignal, type Resource, type ResourceReturn } from "solid-js";

function mediaQuery(query: string) {
  const m = window.matchMedia(query);
  const [matches, setMatches] = createSignal(m.matches);
  m.addEventListener("change", (e) => setMatches(e.matches));
  return matches;
}
/** Tailwind's md and lg breakpoints, for parts that should not mount, and fetch, on a phone. */
export const atLeastMd = mediaQuery("(min-width: 768px)");
export const atLeastLg = mediaQuery("(min-width: 1024px)");

export const STATUS: Record<Status, { label: string; color: string; soft: string; rank: number }> = {
  waiting: { label: "Needs you", color: "var(--waiting)", soft: "var(--waiting-soft)", rank: 0 },
  working: { label: "Working", color: "var(--working)", soft: "var(--working-soft)", rank: 1 },
  polling: { label: "Polling", color: "var(--working)", soft: "var(--working-soft)", rank: 2 },
  idle: { label: "Done", color: "var(--idle)", soft: "var(--idle-soft)", rank: 3 },
  unknown: { label: "Running", color: "var(--fg-3)", soft: "var(--hover)", rank: 4 },
  ended: { label: "Ended", color: "var(--ended)", soft: "var(--hover)", rank: 5 },
  stale: { label: "Gone", color: "var(--ended)", soft: "var(--hover)", rank: 6 },
};

export const alive = (s: Status) => s !== "ended" && s !== "stale";

export function worst(agents: Agent[]): Status | null {
  let best: Status | null = null;
  for (const a of agents) if (alive(a.status) && (best === null || STATUS[a.status].rank < STATUS[best].rank)) best = a.status;
  return best;
}

/** "12s", "4m", "3h", "2d" since a unix time in seconds. */
export function age(ts: number, now: number): string {
  if (!ts) return "";
  const s = Math.max(0, Math.floor(now / 1000 - ts));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

export function until(ts: number, now: number): string {
  const s = Math.max(0, Math.floor(ts - now / 1000));
  if (s < 3600) return `${Math.ceil(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
}

/** Subsequence match with a score that favours word starts and runs. Returns null when it does not match. */
export function fuzzy(query: string, text: string): { score: number; hits: number[] } | null {
  const q = query.toLowerCase().replace(/\s+/g, "");
  if (!q) return { score: 0, hits: [] };
  const t = text.toLowerCase();
  const hits: number[] = [];
  let score = 0;
  let ti = 0;
  let prev = -2;
  for (const ch of q) {
    const i = t.indexOf(ch, ti);
    if (i < 0) return null;
    hits.push(i);
    const start = i === 0 || "/-_. ".includes(t[i - 1]);
    score += 1 + (i === prev + 1 ? 3 : 0) + (start ? 4 : 0);
    prev = i;
    ti = i + 1;
  }
  // Prefer matches near the end of a path: the repo name, not its parents.
  score -= (t.length - prev) * 0.02;
  return { score, hits };
}

/** Space-separated words must all match, in any order. */
export function fuzzyWords(query: string, text: string): number | null {
  let total = 0;
  for (const w of query.trim().split(/\s+/).filter(Boolean)) {
    const m = fuzzy(w, text);
    if (!m) return null;
    total += m.score;
  }
  return total;
}

export function basename(path: string): string {
  const parts = path.replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || path;
}

export function cls(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}

export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

export type { KeyPart } from "./keys";
export const keyParts = (combo: string, labels: KeyLabels = keyLabels()) => parts(combo, labels, isMac);
export const keyText = (combo: string, labels: KeyLabels = keyLabels()) => text(combo, labels, isMac);

/** Short model name: claude-opus-5-5 → Opus 5.5. */
export function modelName(m: string | null): string | null {
  if (!m) return null;
  const r = /claude-([a-z]+)-(\d+)(?:-(\d+))?/.exec(m);
  if (!r) return m;
  return `${r[1][0].toUpperCase()}${r[1].slice(1)} ${r[2]}${r[3] && r[3].length <= 2 ? "." + r[3] : ""}`;
}

/** What `/model` takes: a bare `/model` opens a menu in the terminal that the page cannot drive. */
export const MODELS = [
  { label: "Opus 5.5", arg: "opus" },
  { label: "Sonnet 5.5", arg: "sonnet" },
  { label: "Haiku 5.5", arg: "haiku" },
  { label: "Fable 5.2", arg: "claude-fable-5-2" },
];

export function tokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

export function money(n: number | null): string | null {
  if (n == null) return null;
  return n < 1 ? `$${n.toFixed(2)}` : `$${n.toFixed(n < 10 ? 2 : 0)}`;
}

/** The line of a tool input worth showing: the command, the file, the pattern. */
export function toolLine(input: Record<string, unknown>): string | null {
  for (const k of ["command", "file_path", "pattern", "query", "url", "skill", "description", "prompt", "path"]) {
    const v = input[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

/** Layouts such as Swedish type [ ] { } | \ @ $ with Option (Mac) or AltGr, which browsers report as Alt or Ctrl+Alt. Such keys are characters, not shortcuts. */
export const layoutChar = (e: KeyboardEvent) =>
  /^[!-/:-@[-`{-~]$/.test(e.key) && (e.getModifierState("AltGraph") || (e.altKey && !e.ctrlKey && !e.metaKey));

/** Ctrl or Alt held for a shortcut, not to type a character. */
export const chordMod = (e: KeyboardEvent) => (e.ctrlKey || e.altKey) && !layoutChar(e);

export const errorText = (e: unknown) => (e instanceof Error ? (e.stack?.includes(e.message) ? e.stack : `${e.message}\n${e.stack ?? ""}`) : String(e));

/**
 * createResource, but a failed fetch reads as undefined instead of throwing. Solid throws a resource's
 * error on read, up to the nearest ErrorBoundary, so one tool that fails (glci, glab, …) took down the
 * whole view. Show r.error where it matters.
 */
export const safeResource = ((...args: unknown[]) => {
  const [r, actions] = (createResource as (...a: unknown[]) => ResourceReturn<unknown>)(...args);
  const read = (() => (r.error ? undefined : r())) as Resource<unknown>;
  Object.defineProperties(read, {
    state: { get: () => r.state },
    error: { get: () => r.error },
    loading: { get: () => r.loading },
    latest: { get: () => (r.error ? undefined : r.latest) },
  });
  return [read, actions];
}) as typeof createResource;
