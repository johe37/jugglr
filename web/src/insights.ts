/** [time, repo, model, input, output, cache read, cache write, replies], one row per hour. */
type TokenRow = [number, string, string, number, number, number, number, number];

export interface Report {
  /** False while the hub reads the transcripts the first time. */
  ready: boolean;
  tokens: TokenRow[];
  /** [time, repo, prompts] */
  prompts: [number, string, number][];
  /** [time, tool, calls] */
  tools: [number, string, number][];
  /** [time, repo, "program" or "program subcommand", runs] */
  commands?: [number, string, string, number][];
  /** [repo, first, last] */
  sessions: [string, number, number][];
  /** [time, 5-hour %, weekly %], one row per change. */
  limits: [number, number | null, number | null][];
}

export interface Tokens {
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
  replies: number;
}

const zero = (): Tokens => ({ input: 0, output: 0, cache_read: 0, cache_write: 0, replies: 0 });

function add(a: Tokens, r: TokenRow) {
  a.input += r[3];
  a.output += r[4];
  a.cache_read += r[5];
  a.cache_write += r[6];
  a.replies += r[7];
}

export const total = (t: Tokens) => t.input + t.output + t.cache_read + t.cache_write;

/** Share of the prompt read from the cache. */
export const cacheHit = (t: Tokens) => {
  const prompt = t.input + t.cache_read + t.cache_write;
  return prompt ? t.cache_read / prompt : 0;
};

// USD per million tokens: input, output, cache read. Most specific first. Cache writes cost 1.25 × input.
const PRICES: [string, number, number, number][] = [
  ["claude-fable-5-2", 8, 40, 0.2],
  ["claude-mythos-5-2", 8, 40, 0.2],
  ["claude-fable-5", 10, 50, 1],
  ["claude-mythos-5", 10, 50, 1],
  ["claude-opus-5-5", 4, 20, 0.2],
  ["claude-opus-5", 5, 25, 0.5],
  ["claude-opus-4", 5, 25, 0.5],
  ["claude-sonnet-5-5", 2, 10, 0.1],
  ["claude-sonnet-5", 2, 10, 0.2],
  ["claude-sonnet-4", 3, 15, 0.3],
  ["claude-haiku-5-5", 0.1, 0.5, 0.01],
  ["claude-haiku-4", 1, 5, 0.1],
];

/** What the tokens would cost at API prices, or null for a model without a known price. */
export function cost(model: string, t: Tokens): number | null {
  const p = PRICES.find(([prefix]) => model.startsWith(prefix));
  if (!p) return null;
  const [, i, o, r] = p;
  return (t.input * i + t.cache_write * i * 1.25 + t.output * o + t.cache_read * r) / 1e6;
}

/** A repository's short name; the home directory is "~". */
export function repoName(path: string): string {
  return path === "" ? "Unknown" : /^\/(var\/)?home\/[^/]+\/?$/.test(path) || /^\/Users\/[^/]+\/?$/.test(path) ? "~" : path.replace(/\/+$/, "").split("/").pop()!;
}

/** mcp__server__tool → tool, with server. */
export function toolName(name: string): { name: string; server: string | null } {
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  return m ? { name: m[2], server: m[1] } : { name, server: null };
}

export const DAY = 86400;

/** Local midnight on the day of `t`. */
export function dayStart(t: number): number {
  const d = new Date(t * 1000);
  d.setHours(0, 0, 0, 0);
  return d.getTime() / 1000;
}

/** Local midnights from the day `from` is in up to the day `until` is in. DST days are 23 or 25 hours long. */
export function days(from: number, until: number): number[] {
  const out: number[] = [];
  const d = new Date(dayStart(from) * 1000);
  while (d.getTime() / 1000 <= until) {
    out.push(d.getTime() / 1000);
    d.setDate(d.getDate() + 1);
  }
  return out;
}

export interface Filter {
  repo: string | null;
  model: string | null;
}

export interface Totals {
  tokens: Tokens;
  cost: number;
  prompts: number;
  sessions: number;
}

export interface Summary {
  from: number;
  until: number;
  cur: Totals;
  prev: Totals;
  /** Models by tokens over both periods and every repo, so a filter never repaints a model. */
  palette: string[];
  days: { t: number; byModel: Map<string, Tokens>; cost: number }[];
  models: { model: string; tokens: Tokens; cost: number | null }[];
  repos: { name: string; tokens: Tokens; cost: number; prompts: number; sessions: number }[];
  /** Replies by weekday (Monday first) and hour. */
  heat: number[][];
  tools: { name: string; calls: number }[];
  /** Programs the Bash tool ran, with their subcommands. */
  commands: Command[];
}

export interface Command {
  name: string;
  runs: number;
  subs: { name: string; runs: number }[];
}

/** Series slots; models past these share "Other". */
export const SLOTS = 4;

export function summarize(r: Report, span: number, until: number, f: Filter): Summary {
  // Whole days, today included.
  const from = dayStart(until - (span - 1) * DAY);
  const prevFrom = dayStart(from - span * DAY + DAY / 2);
  const repoOk = (repo: string) => !f.repo || repoName(repo) === f.repo;
  const modelOk = (model: string) => !f.model || model === f.model;

  const byModelAll = new Map<string, number>();
  for (const row of r.tokens) byModelAll.set(row[2], (byModelAll.get(row[2]) ?? 0) + row[3] + row[4] + row[5] + row[6]);
  const palette = [...byModelAll.entries()].sort((a, b) => b[1] - a[1]).map(([m]) => m);

  const totals = (): Totals => ({ tokens: zero(), cost: 0, prompts: 0, sessions: 0 });
  const cur = totals();
  const prev = totals();
  const dayList = days(from, until).map((t) => ({ t, byModel: new Map<string, Tokens>(), cost: 0 }));
  const dayIndex = (t: number) => {
    let lo = 0;
    let hi = dayList.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (dayList[mid].t <= t) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const models = new Map<string, Tokens>();
  const repos = new Map<string, { name: string; tokens: Tokens; cost: number; prompts: number; sessions: number }>();
  const repo = (path: string) => {
    const name = repoName(path);
    let e = repos.get(name);
    if (!e) repos.set(name, (e = { name, tokens: zero(), cost: 0, prompts: 0, sessions: 0 }));
    return e;
  };
  const heat = Array.from({ length: 7 }, () => new Array<number>(24).fill(0));

  for (const row of r.tokens) {
    const [t, path, model] = row;
    if (t < prevFrom || !repoOk(path) || !modelOk(model)) continue;
    const one = zero();
    add(one, row);
    const c = cost(model, one) ?? 0;
    if (t < from) {
      add(prev.tokens, row);
      prev.cost += c;
      continue;
    }
    add(cur.tokens, row);
    cur.cost += c;
    const d = dayList[dayIndex(t)];
    let m = d.byModel.get(model);
    if (!m) d.byModel.set(model, (m = zero()));
    add(m, row);
    d.cost += c;
    let mt = models.get(model);
    if (!mt) models.set(model, (mt = zero()));
    add(mt, row);
    const e = repo(path);
    add(e.tokens, row);
    e.cost += c;
    const date = new Date(t * 1000);
    heat[(date.getDay() + 6) % 7][date.getHours()] += row[7];
  }
  // Prompts and sessions have no model.
  if (!f.model) {
    for (const [t, path, n] of r.prompts) {
      if (t < prevFrom || !repoOk(path)) continue;
      if (t < from) prev.prompts += n;
      else {
        cur.prompts += n;
        repo(path).prompts += n;
      }
    }
    for (const [path, first] of r.sessions) {
      if (first < prevFrom || !repoOk(path)) continue;
      if (first < from) prev.sessions++;
      else {
        cur.sessions++;
        repo(path).sessions++;
      }
    }
  }
  const tools = new Map<string, number>();
  // Tool calls are kept without repo or model, and commands without model, so those filters pass them all.
  for (const [t, name, n] of r.tools) if (t >= from) tools.set(name, (tools.get(name) ?? 0) + n);
  const commands = new Map<string, { runs: number; subs: Map<string, number> }>();
  for (const [t, path, cmd, n] of r.commands ?? []) {
      if (t < from || !repoOk(path)) continue;
      const [prog, sub] = cmd.split(" ");
      let c = commands.get(prog);
      if (!c) commands.set(prog, (c = { runs: 0, subs: new Map() }));
      c.runs += n;
      if (sub) c.subs.set(sub, (c.subs.get(sub) ?? 0) + n);
    }

  return {
    from,
    until,
    cur,
    prev,
    palette,
    days: dayList,
    models: [...models.entries()].map(([model, tokens]) => ({ model, tokens, cost: cost(model, tokens) })).sort((a, b) => total(b.tokens) - total(a.tokens)),
    repos: [...repos.values()].filter((e) => total(e.tokens) || e.prompts).sort((a, b) => total(b.tokens) - total(a.tokens) || b.prompts - a.prompts),
    heat,
    tools: [...tools.entries()].map(([name, calls]) => ({ name, calls })).sort((a, b) => b.calls - a.calls),
    commands: [...commands.entries()]
      .map(([name, c]) => ({ name, runs: c.runs, subs: [...c.subs.entries()].map(([name, runs]) => ({ name, runs })).sort((a, b) => b.runs - a.runs) }))
      .sort((a, b) => b.runs - a.runs),
  };
}

/** The series slot of a model, 1 to SLOTS, or 0 for "Other". */
export function slot(palette: string[], model: string): number {
  const i = palette.indexOf(model);
  return i >= 0 && i < SLOTS ? i + 1 : 0;
}

export const seriesColor = (s: number) => (s ? `var(--series-${s})` : "var(--series-other)");

/** A rounded scale maximum and its ticks: 0, step, 2·step … */
export function niceTicks(max: number, count = 4): number[] {
  if (max <= 0) return [0, 1];
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  const out: number[] = [];
  for (let v = 0; v < max + step * 0.999; v += step) out.push(v);
  return out;
}
