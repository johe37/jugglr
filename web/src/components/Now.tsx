import { type JSX, For, Index, Show, createMemo, createSignal, onCleanup } from "solid-js";
import { getJSON, type UsageWindow } from "../api";
import { type Forecast, type Now as NowData, type Owner, type Proc, beatsCpu, beatsMem, busyFirst, bytes, forecast, span, steady } from "../now";
import { type Route, agentRoute, go, now, state } from "../store";
import { STATUS, alive, cls } from "../util";
import { JobMark } from "./MrPipeline";
import { ShareBar } from "./charts";
import { Bot, Monitor } from "./icons";
import { Card, PageSection, StatusDot } from "./ui";

const POLL = 2000;
const WINDOW = 600;

const pct = (n: number) => `${n < 10 ? n.toFixed(1).replace(/\.0$/, "") : Math.round(n)}%`;
const ownerKey = (o: Owner | null) => (!o ? "" : o.kind === "agent" ? o.key : `${o.workspace}/${o.window}`);

/** A memo of `items` in a steady order, see `steady`. */
function useSteady<T>(items: () => T[], key: (t: T) => string, value: (t: T) => number, beats: (a: number, b: number) => boolean) {
  let prev: string[] = [];
  return createMemo(() => {
    const list = steady(prev, items(), key, value, beats);
    prev = list.map(key);
    return list;
  });
}

const clock = (t: number) => new Date(t * 1000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

function Sparkline(p: { points: [number, number][]; max: number; color: string; until: number }) {
  const path = createMemo(() => {
    const from = p.until - WINDOW;
    const pts = p.points.filter(([t]) => t >= from).map(([t, v]) => [((t - from) / WINDOW) * 100, 30 - (Math.min(v, p.max) / (p.max || 1)) * 28] as const);
    if (pts.length < 2) return null;
    const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(2)},${y.toFixed(2)}`).join("");
    return { line, area: `${line}L${pts[pts.length - 1][0].toFixed(2)},30L${pts[0][0].toFixed(2)},30Z` };
  });
  return (
    <svg viewBox="0 0 100 30" preserveAspectRatio="none" class="mt-2 h-9 w-full" aria-hidden="true">
      <Show when={path()}>
        {(d) => (
          <>
            <path d={d().area} fill={`color-mix(in oklab, ${p.color} 18%, transparent)`} />
            <path d={d().line} fill="none" stroke={p.color} stroke-width="1.5" vector-effect="non-scaling-stroke" stroke-linejoin="round" />
          </>
        )}
      </Show>
    </svg>
  );
}

function Meter(p: { value: number; max: number }) {
  const share = () => (p.max ? p.value / p.max : 0);
  return (
    <div class="mt-2 h-1.5 overflow-hidden rounded-full bg-hover">
      <div
        class="h-full rounded-full transition-[width] duration-500"
        style={{ width: `${Math.min(100, share() * 100)}%`, background: share() >= 0.9 ? "var(--danger)" : share() >= 0.75 ? "var(--waiting)" : "var(--series-1)" }}
      />
    </div>
  );
}

export function Tile(p: { label: string; value: string; sub?: string; title?: string; children?: JSX.Element }) {
  return (
    <div class="min-w-0 bg-panel px-4 py-3" title={p.title}>
      <div class="text-sm text-fg-2">{p.label}</div>
      <div class="mt-0.5 flex items-baseline gap-2">
        <span class="text-xl font-semibold tabular-nums text-fg">{p.value}</span>
        <Show when={p.sub}>
          <span class="truncate text-xs tabular-nums text-fg-3">{p.sub}</span>
        </Show>
      </div>
      {p.children}
    </div>
  );
}

function Machine(p: { d: NowData }) {
  const until = () => Math.floor(now() / 1000);
  const series = (i: 1 | 2 | 3) => p.d.history.map((h) => [h[0], h[i]] as [number, number]);
  const cores = () => p.d.host.cores;
  return (
    <section class="overflow-hidden rounded-xl border border-line">
      <header class="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-line bg-panel px-4 py-3">
        <h2 class="text-md font-semibold text-fg">{p.d.host.name || "This machine"}</h2>
        <span class="text-sm text-fg-3">
          {p.d.host.os} · {p.d.host.arch} · {cores()} cores{p.d.boot ? ` · up ${span(until() - p.d.boot)}` : ""} · {p.d.procs} processes
        </span>
      </header>
      <div class="grid grid-cols-1 gap-px bg-line sm:grid-cols-2 xl:grid-cols-4">
        <Tile label="CPU" value={pct(p.d.cpu)} sub="last 10 minutes" title="Share of all cores in use">
          <Sparkline points={series(1)} max={100} color="var(--series-1)" until={until()} />
        </Tile>
        <Tile label="Memory" value={bytes(p.d.mem_used)} sub={`of ${bytes(p.d.mem_total)}`}>
          <Sparkline points={series(2)} max={p.d.mem_total} color="var(--series-2)" until={until()} />
        </Tile>
        <Tile label="Load" value={p.d.load[0].toFixed(2)} sub={`${p.d.load[1].toFixed(2)} · ${p.d.load[2].toFixed(2)}`} title={`Processes that run or wait to run, over 1, 5 and 15 minutes. ${cores()} is a full machine.`}>
          <Sparkline points={series(3)} max={Math.max(cores(), ...p.d.history.map((h) => h[3]))} color="var(--series-3)" until={until()} />
        </Tile>
        <Show when={p.d.disk} fallback={<Tile label="Disk" value="—" />}>
          {(disk) => (
            <Tile label="Disk" value={bytes(disk().free)} sub={`free of ${bytes(disk().total)}`} title="On the disk that holds your home directory">
              <div class="h-9 pt-3">
                <Meter value={disk().total - disk().free} max={disk().total} />
              </div>
            </Tile>
          )}
        </Show>
      </div>
    </section>
  );
}

function owner(o: Owner | null): { label: string; route: Route | null } | null {
  if (!o) return null;
  if (o.kind === "agent") {
    const a = state.agents.find((a) => a.key === o.key);
    return a ? { label: a.title && a.title !== a.name ? `${a.name} · ${a.title}` : a.name, route: agentRoute(a) } : { label: "Agent", route: null };
  }
  const w = state.workspaces.find((w) => w.name === o.workspace)?.windows.find((w) => w.id === o.window);
  return { label: w ? `${o.workspace} · ${w.name}` : o.workspace, route: { view: "workspace", name: o.workspace, window: o.window } };
}

function OwnerLink(p: { owner: Owner | null; fallback?: string }) {
  const o = () => owner(p.owner);
  return (
    <Show when={o()} fallback={<span class="text-fg-3">{p.fallback ?? "—"}</span>}>
      {(o) => (
        <Show when={o().route} fallback={<span class="truncate">{o().label}</span>}>
          {(r) => (
            <button class="block max-w-full truncate text-left text-fg-2 hover:text-accent hover:underline" title={o().label} onClick={() => go(r())}>
              {o().label}
            </button>
          )}
        </Show>
      )}
    </Show>
  );
}

function Busy(p: { proc: Proc }) {
  return (
    <span class="inline-flex max-w-full items-center gap-1.5 rounded-md bg-hover px-1.5 py-0.5 text-xs tabular-nums text-fg-2" title={p.proc.args ?? p.proc.name}>
      <span class="truncate font-mono text-fg">{p.proc.name}</span>
      <span>{pct(p.proc.cpu)}</span>
      <span class="text-fg-3">{span(p.proc.age)}</span>
    </span>
  );
}

function Agents(p: { d: NowData }) {
  // Not by the time of the last event: that changes with every tool call and reorders the list.
  const list = createMemo(() => state.agents.filter((a) => alive(a.status)).sort((a, b) => busyFirst(a.status) - busyFirst(b.status) || a.name.localeCompare(b.name) || a.key.localeCompare(b.key)));
  return (
    <Card title="Running agents" hint="What each agent does now, and what its processes use. 100% is one full core.">
      <Show when={list().length} fallback={<p class="text-sm text-fg-3">No agents run now.</p>}>
        <ul class="-mx-2 flex flex-col">
          <For each={list()}>
            {(a) => {
              const r = () => p.d.agents[a.key];
              const busy = useSteady(() => r()?.busy ?? [], (b) => String(b.pid), (b) => b.cpu, beatsCpu);
              const doing = () => (a.status === "waiting" ? a.message || "Waits for you" : a.status === "working" ? (a.tool ?? "Thinking") : STATUS[a.status].label);
              return (
                <li>
                  <button class="flex w-full min-w-0 flex-col gap-1.5 rounded-lg px-2 py-2.5 text-left hover:bg-hover" onClick={() => go(agentRoute(a))}>
                    <div class="flex w-full min-w-0 items-center gap-2.5">
                      <StatusDot status={a.status} />
                      <span class="shrink-0 font-medium text-fg">{a.name}</span>
                      <span class="min-w-0 truncate text-sm text-fg-3" title={a.title}>
                        {a.title}
                      </span>
                      <span class="ml-auto shrink-0 text-sm tabular-nums text-fg-2">
                        <Show when={r()} fallback="—">
                          {(r) => (
                            <span title={`${r().procs} processes`}>
                              {pct(r().cpu)} · {bytes(r().rss)}
                            </span>
                          )}
                        </Show>
                      </span>
                    </div>
                    <div class="flex min-w-0 items-center gap-2 pl-[18px] text-sm">
                      <span class={cls("min-w-0 truncate", a.status === "waiting" ? "text-waiting" : "text-fg-2")}>{doing()}</span>
                      <Show when={a.status === "working" || a.status === "waiting"}>
                        <span class="shrink-0 tabular-nums text-fg-3">for {span(now() / 1000 - a.timestamp)}</span>
                      </Show>
                    </div>
                    {/* A working agent keeps the line, so the list does not jump when its commands come and go. */}
                    <Show when={busy().length || a.status === "working"}>
                      <div class="flex min-h-5 min-w-0 flex-wrap gap-1.5 pl-[18px]">
                        <Index each={busy()}>{(proc) => <Busy proc={proc()} />}</Index>
                      </div>
                    </Show>
                  </button>
                </li>
              );
            }}
          </For>
        </ul>
      </Show>
    </Card>
  );
}

function ForecastRow(p: { label: string; w: UsageWindow | null; f: Forecast | null }) {
  const text = () => {
    const f = p.f;
    if (!p.w) return "No data yet";
    if (!f) return "Too little history for a forecast";
    if (f.full) return `Runs out at ${clock(f.full)} at this pace`;
    if (f.rate < 0.05) return "Not in use now";
    return `About ${Math.round(f.atReset)}% when it resets at ${clock(p.w.resets_at)}`;
  };
  return (
    <div class="min-w-0">
      <div class="flex items-baseline justify-between gap-2">
        <span class="text-sm text-fg-2">{p.label}</span>
        <span class="text-xs tabular-nums text-fg-3">{p.f && p.f.rate >= 0.05 ? `+${p.f.rate.toFixed(1)}% an hour` : ""}</span>
      </div>
      <div class="mt-0.5 text-xl font-semibold tabular-nums text-fg">{p.w ? `${Math.round(p.w.used)}%` : "—"}</div>
      <Meter value={p.w?.used ?? 0} max={100} />
      <p class={cls("mt-1.5 text-sm", p.f?.full ? "text-danger" : "text-fg-3")}>{text()}</p>
    </div>
  );
}

function Limits(p: { d: NowData }) {
  const at = () => Math.floor(now() / 60_000) * 60;
  const points = (i: 1 | 2) => p.d.limits.filter((l) => l[i] !== null).map((l) => [l[0], l[i]!] as [number, number]);
  const five = () => state.usage?.five_hour ?? null;
  const week = () => state.usage?.seven_day ?? null;
  return (
    <Card title="Plan limits" hint="Where the limits go at the pace of the last hours">
      <div class="grid gap-5 sm:grid-cols-2 sm:gap-8">
        <ForecastRow label="5-hour limit" w={five()} f={five() && forecast(points(1), five()!.used, five()!.resets_at, 5 * 3600, at(), 3600)} />
        <ForecastRow label="Weekly limit" w={week()} f={week() && forecast(points(2), week()!.used, week()!.resets_at, 7 * 86400, at(), 6 * 3600)} />
      </div>
    </Card>
  );
}

function Shares(p: { d: NowData }) {
  // Processes are in percent of a core; the machine total in percent of all cores.
  const total = () => p.d.cpu * p.d.host.cores;
  const ROWS = 6;
  let prev: string[] = [];
  const rows = createMemo(() => {
    // A row that is in the list stays while it uses a little, so rows do not blink in and out.
    const known = new Set(prev.slice(0, ROWS));
    const list = steady(prev, p.d.shares.filter((s) => s.cpu >= (known.has(ownerKey(s.owner)) ? 0.1 : 0.5)), (s) => ownerKey(s.owner), (s) => s.cpu, beatsCpu);
    prev = list.map((s) => ownerKey(s.owner));
    const top = list.slice(0, ROWS);
    const rest = Math.max(0, total() - top.reduce((a, s) => a + s.cpu, 0));
    return { top, rest };
  });
  const max = () => Math.max(rows().rest, ...rows().top.map((s) => s.cpu), 1);
  return (
    <Card title="Who uses the CPU" hint="Agents and terminals with all the processes they started">
      <div class="flex flex-col gap-2.5">
        <Index each={rows().top}>
          {(s) => (
            <div class="grid h-5 grid-cols-[minmax(0,11rem)_1fr_auto] items-center gap-3 text-sm">
              <OwnerLink owner={s().owner} />
              <ShareBar value={s().cpu} max={max()} />
              <span class="w-24 text-right tabular-nums text-fg-2">
                {pct(s().cpu)} · {bytes(s().rss)}
              </span>
            </div>
          )}
        </Index>
        {/* Empty rows keep the card the same height. */}
        <Index each={Array(ROWS - rows().top.length)}>{() => <div class="h-5" />}</Index>
        <div class="grid grid-cols-[minmax(0,11rem)_1fr_auto] items-center gap-3 text-sm">
          <span class="text-fg-3">Everything else</span>
          <ShareBar value={rows().rest} max={max()} color="var(--fg-3)" />
          <span class="w-24 text-right tabular-nums text-fg-2">{pct(rows().rest)}</span>
        </div>
      </div>
    </Card>
  );
}

const SHOWN = 5;
/** As many as the hub sends, see `TOP` in src/web/now.rs. */
const TOP = 10;

/** The busiest processes by one measure. The two lists share `more`, so their cards stay the same height. */
function Top(p: { title: string; hint: string; list: Proc[]; by: "cpu" | "rss"; more: boolean; onMore: () => void }) {
  const list = useSteady(() => p.list, (t) => String(t.pid), (t) => (p.by === "cpu" ? t.cpu : t.rss), p.by === "cpu" ? beatsCpu : beatsMem);
  const rows = () => list().slice(0, p.more ? TOP : SHOWN);
  return (
    <Card title={p.title} hint={p.hint}>
      <table class="w-full table-fixed text-sm">
        <thead class="text-left text-xs text-fg-3">
          <tr>
            <th class="w-[38%] px-1 pb-2 font-medium">Process</th>
            <th class="px-1 pb-2 font-medium">Started by</th>
            <th class="w-14 px-1 pb-2 text-right font-medium">CPU</th>
            <th class="w-16 px-1 pb-2 text-right font-medium">Memory</th>
          </tr>
        </thead>
        <tbody>
          <Index each={rows()}>
            {(t) => (
              <tr class="border-t border-line/60">
                <td class="truncate px-1 py-1.5" title={t().args ?? t().name}>
                  <span class="font-mono text-fg">{t().name}</span>
                  <Show when={t().args && t().args !== t().name}>
                    <span class="ml-2 font-mono text-xs text-fg-3">{t().args}</span>
                  </Show>
                </td>
                <td class="truncate px-1 py-1.5">
                  <OwnerLink owner={t().owner} />
                </td>
                <td class={cls("px-1 py-1.5 text-right tabular-nums", p.by === "cpu" ? "font-medium text-fg" : "text-fg-3")}>{pct(t().cpu)}</td>
                <td class={cls("px-1 py-1.5 text-right tabular-nums", p.by === "rss" ? "font-medium text-fg" : "text-fg-3")}>{bytes(t().rss)}</td>
              </tr>
            )}
          </Index>
          <Index each={Array(Math.max(0, (p.more ? TOP : SHOWN) - rows().length))}>
            {() => (
              <tr class="border-t border-line/60">
                <td class="px-1 py-1.5 font-mono" colSpan={4}>
                  &nbsp;
                </td>
              </tr>
            )}
          </Index>
        </tbody>
      </table>
      <button class="mt-2 px-1 text-sm text-fg-3 hover:text-fg" onClick={() => p.onMore()}>
        {p.more ? "Show fewer" : "Show more"}
      </button>
    </Card>
  );
}

function Pipelines(p: { d: NowData }) {
  return (
    <Card title="Local GitLab CI" hint="GitLab CI pipelines that glci runs on this machine">
      <Show when={p.d.pipelines.length} fallback={<p class="text-sm text-fg-3">No pipelines run now.</p>}>
        <ul class="-mx-2 flex flex-col">
          <For each={p.d.pipelines}>
            {(pl) => {
              const running = () => pl.jobs.filter(([, s]) => s === "running").length;
              const done = () => pl.jobs.filter(([, s]) => s === "success").length;
              return (
                <li>
                  <button
                    class="flex w-full min-w-0 flex-col gap-1.5 rounded-lg px-2 py-2 text-left hover:bg-hover disabled:hover:bg-transparent"
                    disabled={!pl.workspace}
                    onClick={() => pl.workspace && go({ view: "workspace", name: pl.workspace, window: null })}
                  >
                    <div class="flex w-full items-baseline gap-2 text-sm">
                      <span class="font-medium text-fg">{pl.workspace ?? pl.dir}</span>
                      <span class="tabular-nums text-fg-3">#{pl.id}</span>
                      <span class="ml-auto tabular-nums text-fg-2">
                        {done()}/{pl.jobs.length} done{running() ? ` · ${running()} running` : ""}
                      </span>
                    </div>
                    <div class="flex flex-wrap gap-1.5">
                      <For each={pl.jobs}>
                        {([name, s]) => (
                          <span class="inline-flex items-center gap-1 rounded-md bg-hover px-1.5 py-0.5 text-xs text-fg-2" title={s}>
                            <JobMark status={s} />
                            {name}
                          </span>
                        )}
                      </For>
                    </div>
                  </button>
                </li>
              );
            }}
          </For>
        </ul>
      </Show>
    </Card>
  );
}

function Ports(p: { d: NowData }) {
  return (
    <Card title="Listening ports" hint="Servers your processes run, such as dev servers and databases">
      <Show when={p.d.ports.length} fallback={<p class="text-sm text-fg-3">No process listens on a port.</p>}>
        <table class="w-full table-fixed text-sm">
          <tbody>
            <For each={p.d.ports}>
              {(port) => (
                <tr class="border-t border-line/60 first:border-t-0">
                  <td class="w-16 py-1.5 font-mono tabular-nums text-fg">{port.port}</td>
                  <td class="truncate py-1.5 pr-2 font-mono text-fg-2" title={port.cwd ?? undefined}>
                    {port.name}
                  </td>
                  <td class="truncate py-1.5 pr-2">
                    <Show when={port.owner} fallback={<span class="text-fg-3">{port.workspace ?? "—"}</span>}>
                      <OwnerLink owner={port.owner} />
                    </Show>
                  </td>
                  <td class="w-28 py-1.5 text-right">
                    <span
                      class={cls("rounded-md px-1.5 py-0.5 text-xs", port.public ? "bg-waiting-soft text-waiting" : "text-fg-3")}
                      title={port.public ? "Other machines can connect" : "Only this machine can connect"}
                    >
                      {port.public ? "Network" : "Local only"}
                    </span>
                  </td>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </Show>
    </Card>
  );
}

export function Now() {
  const [data, setData] = createSignal<NowData | null>(null);
  const [more, setMore] = createSignal(false);
  let timer: number | undefined;
  let disposed = false;
  const load = async () => {
    if (!document.hidden) await getJSON<NowData>("/api/now").then(setData, () => {});
    if (!disposed) timer = window.setTimeout(load, POLL);
  };
  load();
  onCleanup(() => {
    disposed = true;
    clearTimeout(timer);
  });
  return (
    <Show
      when={data()?.ready && data()}
      fallback={
        <div class="grid gap-4">
          <div class="skeleton h-[140px]" />
          <div class="skeleton h-72" />
        </div>
      }
    >
      {(d) => (
        <div class="flex flex-col gap-10">
          <PageSection icon={<Monitor size={16} />} title="Host" hint="What this machine does: CPU, memory, processes and servers">
            <Machine d={d()} />
            <div class="grid gap-4 lg:grid-cols-2">
              <Top title="Most CPU" hint="Over the last two seconds. 100% is one full core." list={d().top} by="cpu" more={more()} onMore={() => setMore(!more())} />
              <Top title="Most memory" hint="Resident memory of each process" list={d().top_mem} by="rss" more={more()} onMore={() => setMore(!more())} />
            </div>
            <div class="grid gap-4 lg:grid-cols-2">
              <Shares d={d()} />
              <Ports d={d()} />
            </div>
            <Pipelines d={d()} />
          </PageSection>
          <PageSection icon={<Bot size={16} />} title="Agents" hint="What each agent does, and where the plan limits go">
            <Agents d={d()} />
            <Limits d={d()} />
          </PageSection>
        </div>
      )}
    </Show>
  );
}
