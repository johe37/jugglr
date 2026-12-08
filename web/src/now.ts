import type { Status } from "./api";

export type Owner = { kind: "agent"; key: string } | { kind: "window"; workspace: string; window: string };

export interface Proc {
  pid: number;
  name: string;
  args?: string;
  /** Percent of one core. */
  cpu: number;
  rss: number;
  /** Seconds since it started. */
  age: number;
  owner: Owner | null;
}

export interface Now {
  ready: boolean;
  host: { name: string; os: string; arch: string; cores: number };
  boot: number;
  /** Percent of the whole machine. */
  cpu: number;
  mem_used: number;
  mem_total: number;
  load: [number, number, number];
  disk: { total: number; free: number } | null;
  procs: number;
  /** [time, cpu %, memory used, 1-minute load] */
  history: [number, number, number, number][];
  agents: Record<string, { cpu: number; rss: number; procs: number; busy: Proc[] }>;
  shares: { owner: Owner; cpu: number; rss: number }[];
  /** The busiest processes by CPU and by memory. */
  top: Proc[];
  top_mem: Proc[];
  ports: { port: number; pid: number; name: string; public: boolean; cwd: string | null; workspace: string | null; owner: Owner | null; age: number | null }[];
  pipelines: { dir: string; workspace: string | null; id: number; jobs: [string, string][] }[];
  /** [time, 5-hour %, weekly %] */
  limits: [number, number | null, number | null][];
}

export interface Forecast {
  /** Percent of the limit per hour. */
  rate: number;
  /** When the limit runs out at this pace, if before it resets. */
  full: number | null;
  /** The use at the reset, at this pace. */
  atReset: number;
}

/**
 * Where a plan limit goes at the pace of the last `look` seconds. The history only records changes,
 * so the use at the start of that time is the last value before it, or 0 when the window began inside it.
 */
export function forecast(points: [number, number][], used: number, resetsAt: number, length: number, now: number, look: number): Forecast | null {
  const start = resetsAt - length;
  const from = Math.max(now - look, start);
  let base: [number, number] | null = from === start ? [start, 0] : null;
  for (const [t, v] of points) {
    if (t < start || t > now) continue;
    if (t <= from) base = [from, v];
    else if (!base) base = [t, v];
  }
  if (!base || now - base[0] < 300) return null;
  const perSec = Math.max(0, (used - base[1]) / (now - base[0]));
  const full = perSec > 0 ? now + (100 - used) / perSec : null;
  return {
    rate: perSec * 3600,
    full: full !== null && full < resetsAt ? full : null,
    atReset: Math.min(100, used + perSec * (resetsAt - now)),
  };
}

export function bytes(n: number): string {
  if (n < 1024 ** 2) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 ** 3) return `${Math.round(n / 1024 ** 2)} MB`;
  const g = n / 1024 ** 3;
  return `${g < 10 ? g.toFixed(1) : Math.round(g)} GB`;
}

export function span(secs: number): string {
  const s = Math.max(0, Math.round(secs));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
}

/** Agents that do something now come first: waiting for you, then working. */
export const busyFirst = (s: Status) => (s === "waiting" ? 0 : s === "working" ? 1 : s === "polling" ? 2 : 3);

/**
 * Orders `items` like `prev` (the keys of the last order) so live lists do not reorder on every poll.
 * New items start below the known ones. An item moves above the one before it only when `beats` says so.
 */
export function steady<T>(prev: string[], items: T[], key: (t: T) => string, value: (t: T) => number, beats: (a: number, b: number) => boolean): T[] {
  const by = new Map(items.map((t) => [key(t), t]));
  const known = new Set(prev);
  const list = [...prev.filter((k) => by.has(k)).map((k) => by.get(k)!), ...items.filter((t) => !known.has(key(t))).sort((a, b) => value(b) - value(a))];
  for (let i = 1; i < list.length; i++) {
    for (let j = i; j > 0 && beats(value(list[j]), value(list[j - 1])); j--) [list[j - 1], list[j]] = [list[j], list[j - 1]];
  }
  return list;
}

/** CPU in percent of a core jumps a lot between two samples; only a clear lead changes the order. */
export const beatsCpu = (a: number, b: number) => a > b * 1.5 + 2;
export const beatsMem = (a: number, b: number) => a > b * 1.1;
