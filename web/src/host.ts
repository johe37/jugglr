/** [time, cpu %, peak cpu %, memory, peak memory, load, peak load, memory total, busiest process, its cpu % of one core] */
export type HostPoint = [number, number, number, number, number, number, number, number, string | null, number | null];

export interface HostHistory {
  from: number;
  until: number;
  /** Seconds per point. */
  step: number;
  /** The first minute on record, if any. */
  first: number | null;
  cores: number;
  points: HostPoint[];
}

/** [time, mean, peak] */
export type Band = [number, number, number];

/** Runs of points without a gap: a gap is time when the hub did not run. */
export function segments<T extends [number, ...unknown[]]>(points: T[], step: number): T[][] {
  const out: T[][] = [];
  for (const p of points) {
    const run = out[out.length - 1];
    if (run && p[0] - run[run.length - 1][0] <= step * 2.5) run.push(p);
    else out.push([p]);
  }
  return out;
}

/** The point nearest to `t`, or null when none is within a step and a half. */
export function nearest<T extends [number, ...unknown[]]>(points: T[], t: number, step: number): T | null {
  let lo = 0;
  let hi = points.length - 1;
  if (hi < 0) return null;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid][0] < t) lo = mid + 1;
    else hi = mid;
  }
  const best = [points[lo], points[lo - 1]].filter(Boolean).sort((a, b) => Math.abs(a[0] - t) - Math.abs(b[0] - t))[0];
  return Math.abs(best[0] - t) <= step * 1.5 ? best : null;
}

/** The highest peaks, at least `apart` seconds from each other, so one busy hour does not fill the list. */
export function peaks(points: HostPoint[], count: number, apart: number): HostPoint[] {
  const out: HostPoint[] = [];
  for (const p of [...points].sort((a, b) => b[2] - a[2])) {
    if (out.length >= count) break;
    if (out.every((q) => Math.abs(q[0] - p[0]) >= apart)) out.push(p);
  }
  return out;
}

/** The mean number of agents that worked in each step, from the timeline's spans. */
export function working(spans: [number, number, string][], from: number, until: number, step: number): [number, number][] {
  const start = from - (from % step);
  const n = Math.ceil((until - start) / step);
  const secs = new Array<number>(n).fill(0);
  for (const [s, e, st] of spans) {
    if (st !== "working" && st !== "polling") continue;
    for (let i = Math.max(0, Math.floor((s - start) / step)); i < n && start + i * step < e; i++) {
      const a = Math.max(s, start + i * step);
      const b = Math.min(e, start + (i + 1) * step);
      if (b > a) secs[i] += b - a;
    }
  }
  return secs.map((v, i) => [start + i * step, v / step]);
}

/** Labels for the time axis: every three hours for a day, days for longer. */
export function timeTicks(from: number, until: number): { t: number; label: string }[] {
  const days = until - from > 86400;
  const every = until - from > 8 * 86400 ? 5 : 1;
  const out: { t: number; label: string }[] = [];
  const d = new Date(from * 1000);
  if (days) d.setHours(0, 0, 0, 0);
  else d.setMinutes(0, 0, 0);
  // Steps by the calendar, so a day with a clock change still lands on midnight.
  for (; d.getTime() / 1000 <= until; days ? d.setDate(d.getDate() + every) : d.setHours(d.getHours() + 1)) {
    const t = d.getTime() / 1000;
    if (t < from || (!days && d.getHours() % 3)) continue;
    const label = days
      ? d.toLocaleDateString(undefined, every === 1 ? { weekday: "short" } : { day: "numeric", month: "short" })
      : d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
    out.push({ t, label });
  }
  return out;
}
