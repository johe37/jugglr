import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import { getJSON, type Status, type UsageWindow } from "../api";
import { DAY, type Report, type Summary, SLOTS, cacheHit, cost, dayStart, days, seriesColor, slot, summarize, toolName, total } from "../insights";
import { now, readStored, state, writeStored } from "../store";
import { cls, modelName, money, until } from "../util";
import { Activity } from "./Activity";
import { HostHistory, HostRange, useHostHours } from "./HostHistory";
import { Now } from "./Now";
import { type Column, Heatmap, ShareBar, StackedBars, StepLines, Swatch } from "./charts";
import { Bot, Chart, Monitor, X } from "./icons";
import { Segmented } from "./Settings";
import { Card, PageSection, Spinner } from "./ui";

const RANGES: [number, string][] = [
  [7, "7 days"],
  [30, "30 days"],
  [90, "90 days"],
];

type Metric = "tokens" | "output" | "cost";

const label = (model: string) => modelName(model) ?? model;

function fmt(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 1e6) return `${(n / 1e3).toFixed(n < 1e4 ? 1 : 0).replace(/\.0$/, "")}k`;
  if (n < 1e9) return `${(n / 1e6).toFixed(n < 1e7 ? 2 : 1).replace(/\.?0+$/, "")}M`;
  return `${(n / 1e9).toFixed(2).replace(/\.?0+$/, "")}B`;
}

const usd = (n: number) => (n >= 1000 ? `$${fmt(n)}` : (money(n) ?? "$0"));
const pct = (n: number) => `${Math.round(n * 100)}%`;
const shortDay = (t: number) => new Date(t * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" });
const longDay = (t: number) => new Date(t * 1000).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });

function duration(secs: number): string {
  const m = Math.round(secs / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h${m % 60 ? ` ${m % 60}m` : ""}` : `${Math.floor(h / 24)}d ${h % 24}h`;
}

function Delta(p: { cur: number; prev: number; span: number }) {
  const change = () => (p.prev > 0 ? (p.cur - p.prev) / p.prev : null);
  return (
    <Show when={change() !== null && Math.abs(change()!) >= 0.005} fallback={<span class="text-fg-3">—</span>}>
      <span class="tabular-nums text-fg-2" title={`Compared with the ${p.span} days before`}>
        {change()! > 0 ? "+" : "−"}
        {Math.abs(Math.round(change()! * 100))}%
      </span>
    </Show>
  );
}

function Kpi(p: { label: string; value: string; sub?: string; cur: number; prev: number; span: number; title?: string }) {
  return (
    <div class="min-w-0 bg-panel px-4 py-3" title={p.title}>
      <div class="text-sm text-fg-3">{p.label}</div>
      <div class="mt-1 text-xl font-semibold leading-tight tracking-[-0.02em] tabular-nums text-fg">{p.value}</div>
      <div class="mt-0.5 flex items-center gap-2 text-sm">
        <Delta cur={p.cur} prev={p.prev} span={p.span} />
        <Show when={p.sub}>
          <span class="truncate text-fg-3">{p.sub}</span>
        </Show>
      </div>
    </div>
  );
}

function Legend(p: { items: { name: string; color: string }[] }) {
  return (
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-2">
      <For each={p.items}>
        {(it) => (
          <span class="inline-flex items-center gap-1.5">
            <Swatch color={it.color} />
            {it.name}
          </span>
        )}
      </For>
    </div>
  );
}

function LimitNow(p: { label: string; w: UsageWindow | null; color: string }) {
  return (
    <div class="min-w-0 flex-1">
      <div class="flex items-baseline justify-between gap-2">
        <span class="text-sm text-fg-2">{p.label}</span>
        <Show when={p.w}>{(w) => <span class="text-xs tabular-nums text-fg-3">resets in {until(w().resets_at, now())}</span>}</Show>
      </div>
      <div class="mt-1 text-xl font-semibold tabular-nums text-fg">{p.w ? `${Math.round(p.w.used)}%` : "—"}</div>
      <div class="mt-1.5 h-1.5 overflow-hidden rounded-full bg-hover">
        <div
          class="h-full rounded-full transition-[width] duration-500"
          style={{ width: `${Math.min(100, p.w?.used ?? 0)}%`, background: (p.w?.used ?? 0) >= 90 ? "var(--danger)" : (p.w?.used ?? 0) >= 70 ? "var(--waiting)" : p.color }}
        />
      </div>
      <Show when={p.w?.tokens}>
        {(t) => (
          <div class="mt-1.5 text-xs tabular-nums text-fg-3">
            in {fmt(t().input + t().cache_write)} · out {fmt(t().output)} · cache {fmt(t().cache_read)}
          </div>
        )}
      </Show>
    </div>
  );
}

function Limits(p: { report: Report; until: number; from: number }) {
  const from = () => p.from;
  const series = createMemo(() => {
    const five: [number, number][] = [];
    const week: [number, number][] = [];
    for (const [t, a, b] of p.report.limits) {
      if (a !== null) five.push([t, a]);
      if (b !== null) week.push([t, b]);
    }
    return [
      { name: "5-hour", color: "var(--series-1)", points: five },
      { name: "Weekly", color: "var(--series-2)", points: week },
    ];
  });
  const ticks = createMemo(() => {
    const all = days(from(), p.until).filter((t) => t >= from());
    const every = Math.max(1, Math.ceil(all.length / 6));
    return all.filter((_, i) => (all.length - 1 - i) % every === 0).map((t) => ({ t, label: shortDay(t) }));
  });
  return (
    <Card title="Plan limits" hint="How much of the 5-hour and weekly limits you used" right={<Legend items={series()} />}>
      <div class="mb-5 grid gap-5 sm:grid-cols-2 sm:gap-8">
        <LimitNow label="5-hour limit" w={state.usage?.five_hour ?? null} color="var(--series-1)" />
        <LimitNow label="Weekly limit" w={state.usage?.seven_day ?? null} color="var(--series-2)" />
      </div>
      <Show
        when={p.report.limits.length}
        fallback={<p class="rounded-xl border border-dashed border-line px-4 py-6 text-center text-sm text-fg-3">jugglr records the limits from now on. The history fills in as you work.</p>}
      >
        <StepLines from={from()} until={p.until} series={series()} ticks={ticks()} label="Plan limits used over time" />
      </Show>
    </Card>
  );
}

function TokensByDay(p: { sum: Summary; span: number }) {
  const [metric, setMetric] = createSignal<Metric>((readStored("insights-metric") as Metric) || "tokens");
  createEffect(() => writeStored("insights-metric", metric()));
  const shown = createMemo(() => {
    const seen = new Set<number>();
    for (const d of p.sum.days) for (const m of d.byModel.keys()) seen.add(slot(p.sum.palette, m));
    return [...Array(SLOTS + 1).keys()].map((i) => (i + 1) % (SLOTS + 1)).filter((s) => seen.has(s));
  });
  const name = (s: number) => (s ? label(p.sum.palette[s - 1]) : "Other");
  const columns = createMemo((): Column[] =>
    p.sum.days.map((d) => {
      const by = new Map<number, number>();
      for (const [m, t] of d.byModel) {
        const v = metric() === "tokens" ? total(t) : metric() === "output" ? t.output : (cost(m, t) ?? 0);
        const s = slot(p.sum.palette, m);
        by.set(s, (by.get(s) ?? 0) + v);
      }
      return {
        label: p.span <= 7 ? new Date(d.t * 1000).toLocaleDateString(undefined, { weekday: "short" }) : shortDay(d.t),
        title: longDay(d.t),
        parts: shown().map((s) => ({ name: name(s), color: seriesColor(s), value: by.get(s) ?? 0 })),
      };
    }),
  );
  return (
    <Card
      title="Usage per day"
      hint={metric() === "cost" ? "What it would cost at API prices, per model" : metric() === "output" ? "Tokens the models wrote, per model" : "Input, output and cache tokens, per model"}
      right={
        <Segmented
          label="Measure"
          value={metric()}
          onChange={setMetric}
          options={[
            ["tokens", "Tokens"],
            ["output", "Output"],
            ["cost", "Cost"],
          ]}
        />
      }
    >
      <StackedBars columns={columns()} format={metric() === "cost" ? usd : fmt} label="Usage per day by model" />
      <div class="mt-3">
        <Legend items={shown().map((s) => ({ name: name(s), color: seriesColor(s) }))} />
      </div>
    </Card>
  );
}

function Models(p: { sum: Summary; selected: string | null; onSelect: (m: string | null) => void }) {
  const max = () => Math.max(1, ...p.sum.models.map((m) => total(m.tokens)));
  return (
    <Card title="Models" hint="Click a model to see only its usage">
      <Show when={p.sum.models.length} fallback={<p class="text-sm text-fg-3">No replies in this period.</p>}>
        <div class="-mx-2 overflow-x-auto">
          <table class="w-full min-w-[420px] text-sm">
            <thead>
              <tr class="text-left text-xs text-fg-3">
                <th class="px-2 pb-2 font-medium">Model</th>
                <th class="px-2 pb-2 text-right font-medium">Tokens</th>
                <th class="px-2 pb-2 text-right font-medium">Output</th>
                <th class="px-2 pb-2 text-right font-medium" title="Share of the prompt read from the cache">Cache hits</th>
                <th class="px-2 pb-2 text-right font-medium" title="At API prices">Cost</th>
              </tr>
            </thead>
            <tbody>
              <For each={p.sum.models}>
                {(m) => (
                  <tr
                    class={cls("cursor-pointer border-t border-line transition-colors hover:bg-hover/60", p.selected === m.model && "bg-accent-soft")}
                    onClick={() => p.onSelect(p.selected === m.model ? null : m.model)}
                  >
                    <td class="px-2 py-2">
                      <div class="flex items-center gap-2">
                        <Swatch color={seriesColor(slot(p.sum.palette, m.model))} />
                        <span class="font-medium text-fg">{label(m.model)}</span>
                      </div>
                      <ShareBar class="mt-1.5" value={total(m.tokens)} max={max()} color={seriesColor(slot(p.sum.palette, m.model))} />
                    </td>
                    <td class="px-2 py-2 text-right tabular-nums text-fg">{fmt(total(m.tokens))}</td>
                    <td class="px-2 py-2 text-right tabular-nums text-fg-2">{fmt(m.tokens.output)}</td>
                    <td class="px-2 py-2 text-right tabular-nums text-fg-2">{pct(cacheHit(m.tokens))}</td>
                    <td class="px-2 py-2 text-right tabular-nums text-fg-2">{m.cost === null ? "—" : usd(m.cost)}</td>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        </div>
      </Show>
    </Card>
  );
}

function Repos(p: { sum: Summary; selected: string | null; onSelect: (r: string | null) => void }) {
  const [all, setAll] = createSignal(false);
  const SHOWN = 12;
  const max = () => Math.max(1, ...p.sum.repos.map((r) => total(r.tokens)));
  const list = () => (all() ? p.sum.repos : p.sum.repos.slice(0, SHOWN));
  return (
    <Card title="Repositories" hint="Worktrees count as their repository. Click one to filter.">
      <Show when={p.sum.repos.length} fallback={<p class="text-sm text-fg-3">No sessions in this period.</p>}>
        <div class="-mx-2 overflow-x-auto">
          <table class="w-full min-w-[420px] text-sm">
            <thead>
              <tr class="text-left text-xs text-fg-3">
                <th class="px-2 pb-2 font-medium">Repository</th>
                <th class="px-2 pb-2 text-right font-medium">Tokens</th>
                <th class="px-2 pb-2 text-right font-medium">Prompts</th>
                <th class="px-2 pb-2 text-right font-medium">Sessions</th>
                <th class="px-2 pb-2 text-right font-medium" title="At API prices">Cost</th>
              </tr>
            </thead>
            <tbody>
              <For each={list()}>
                {(r) => (
                  <tr class={cls("cursor-pointer border-t border-line transition-colors hover:bg-hover/60", p.selected === r.name && "bg-accent-soft")} onClick={() => p.onSelect(p.selected === r.name ? null : r.name)}>
                    <td class="max-w-0 px-2 py-2">
                      <div class="truncate font-medium text-fg">{r.name}</div>
                      <ShareBar class="mt-1.5" value={total(r.tokens)} max={max()} />
                    </td>
                    <td class="px-2 py-2 text-right tabular-nums text-fg">{fmt(total(r.tokens))}</td>
                    <td class="px-2 py-2 text-right tabular-nums text-fg-2">{r.prompts || "—"}</td>
                    <td class="px-2 py-2 text-right tabular-nums text-fg-2">{r.sessions || "—"}</td>
                    <td class="px-2 py-2 text-right tabular-nums text-fg-2">{usd(r.cost)}</td>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        </div>
        <Show when={p.sum.repos.length > SHOWN}>
          <button class="mt-3 text-sm text-fg-3 hover:text-fg-2" onClick={() => setAll(!all())}>
            {all() ? "Show fewer" : `Show all ${p.sum.repos.length}`}
          </button>
        </Show>
      </Show>
    </Card>
  );
}

function Tools(p: { sum: Summary; filtered: boolean }) {
  const [all, setAll] = createSignal(false);
  const SHOWN = 10;
  const max = () => p.sum.tools[0]?.calls ?? 1;
  const totalCalls = () => p.sum.tools.reduce((s, t) => s + t.calls, 0);
  return (
    <Card title="Tools" hint={p.filtered ? "For every repository and model" : `${fmt(totalCalls())} tool calls`}>
      <Show when={p.sum.tools.length} fallback={<p class="text-sm text-fg-3">No tool calls in this period.</p>}>
        <div class="flex flex-col gap-2.5">
          <For each={all() ? p.sum.tools : p.sum.tools.slice(0, SHOWN)}>
            {(t) => {
              const n = toolName(t.name);
              return (
                <div class="grid grid-cols-[minmax(0,10rem)_1fr_auto] items-center gap-3 text-sm" title={t.name}>
                  <span class="truncate text-fg">
                    {n.name}
                    <Show when={n.server}>
                      <span class="ml-1.5 text-xs text-fg-3">{n.server}</span>
                    </Show>
                  </span>
                  <ShareBar value={t.calls} max={max()} />
                  <span class="w-14 text-right tabular-nums text-fg-2">{fmt(t.calls)}</span>
                </div>
              );
            }}
          </For>
        </div>
        <Show when={p.sum.tools.length > SHOWN}>
          <button class="mt-3 text-sm text-fg-3 hover:text-fg-2" onClick={() => setAll(!all())}>
            {all() ? "Show fewer" : `Show all ${p.sum.tools.length}`}
          </button>
        </Show>
      </Show>
    </Card>
  );
}

function Commands(p: { sum: Summary; byModel: boolean }) {
  const [all, setAll] = createSignal(false);
  const SHOWN = 10;
  const max = () => p.sum.commands[0]?.runs ?? 1;
  const runs = () => p.sum.commands.reduce((s, c) => s + c.runs, 0);
  return (
    <Card title="Commands" hint={p.byModel ? "For every model" : `${fmt(runs())} programs run by the Bash tool`}>
      <Show when={p.sum.commands.length} fallback={<p class="text-sm text-fg-3">No shell commands in this period.</p>}>
        <div class="flex flex-col gap-2.5">
          <For each={all() ? p.sum.commands : p.sum.commands.slice(0, SHOWN)}>
            {(c) => (
              <div class="grid grid-cols-[minmax(0,10rem)_1fr_auto] items-center gap-x-3 text-sm">
                <span class="truncate font-mono text-base text-fg">{c.name}</span>
                <ShareBar value={c.runs} max={max()} />
                <span class="w-14 text-right tabular-nums text-fg-2">{fmt(c.runs)}</span>
                <Show when={c.subs.length}>
                  <span
                    class="col-span-3 -mt-1 truncate text-xs text-fg-3"
                    title={c.subs.map((s) => `${c.name} ${s.name}: ${s.runs}`).join("\n")}
                  >
                    <For each={c.subs.slice(0, 5)}>
                      {(s, i) => (
                        <>
                          <Show when={i()}>
                            <span class="mx-1.5 text-fg-3/60">·</span>
                          </Show>
                          <span class="font-mono text-fg-2">{s.name}</span> <span class="tabular-nums">{fmt(s.runs)}</span>
                        </>
                      )}
                    </For>
                    <Show when={c.subs.length > 5}>
                      <span class="ml-1.5">+{c.subs.length - 5}</span>
                    </Show>
                  </span>
                </Show>
              </div>
            )}
          </For>
        </div>
        <Show when={p.sum.commands.length > SHOWN}>
          <button class="mt-3 text-sm text-fg-3 hover:text-fg-2" onClick={() => setAll(!all())}>
            {all() ? "Show fewer" : `Show all ${p.sum.commands.length}`}
          </button>
        </Show>
      </Show>
    </Card>
  );
}

interface Timeline {
  from: number;
  until: number;
  lanes: { spans: [number, number, Status][] }[];
}

/** Working and waiting time per day, from the status history the hooks keep for a month. */
function AgentTime(p: { span: number; until: number }) {
  const shownDays = () => Math.min(p.span, 31);
  const [data, setData] = createSignal<Timeline | null>(null);
  let seq = 0;
  const load = () => {
    const id = ++seq;
    return getJSON<Timeline>(`/api/timeline?hours=${shownDays() * 24}`).then((d) => id === seq && setData(d), () => {});
  };
  createEffect(on(shownDays, load));
  const timer = setInterval(() => !document.hidden && load(), 120_000);
  onCleanup(() => clearInterval(timer));

  const sums = createMemo(() => {
    const d = data();
    const list = days(dayStart(p.until - (shownDays() - 1) * DAY), p.until);
    const work = new Array<number>(list.length).fill(0);
    const wait = new Array<number>(list.length).fill(0);
    if (d)
      for (const l of d.lanes)
        for (const [s, e, st] of l.spans) {
          const into = st === "waiting" ? wait : st === "working" || st === "polling" ? work : null;
          if (!into) continue;
          // A span over midnight counts on both days.
          for (let i = 0; i < list.length; i++) {
            const a = Math.max(s, list[i]);
            const b = Math.min(e, list[i + 1] ?? Infinity);
            if (b > a) into[i] += b - a;
          }
        }
    return { list, work, wait };
  });
  const totals = () => ({ work: sums().work.reduce((a, b) => a + b, 0), wait: sums().wait.reduce((a, b) => a + b, 0) });
  const columns = createMemo((): Column[] =>
    sums().list.map((t, i) => ({
      label: shownDays() <= 7 ? new Date(t * 1000).toLocaleDateString(undefined, { weekday: "short" }) : shortDay(t),
      title: longDay(t),
      parts: [
        { name: "Working", color: "var(--working)", value: sums().work[i] / 3600 },
        { name: "Waiting for you", color: "var(--waiting)", value: sums().wait[i] / 3600 },
      ],
    })),
  );
  const hours = (h: number) => (h >= 1 || h === 0 ? `${+h.toFixed(1)}h` : `${Math.round(h * 60)}m`);
  return (
    <Card
      title="Agent time"
      hint={`Hours your agents worked, and waited for you${p.span > 31 ? ", for the last 31 days" : ""}`}
      right={
        <div class="flex items-center gap-4 text-sm tabular-nums text-fg-2">
          <span class="inline-flex items-center gap-1.5">
            <Swatch color="var(--working)" /> Working {duration(totals().work)}
          </span>
          <span class="inline-flex items-center gap-1.5">
            <Swatch color="var(--waiting)" /> Waiting {duration(totals().wait)}
          </span>
        </div>
      }
    >
      <Show when={data()} fallback={<div class="skeleton h-[220px]" />}>
        <StackedBars columns={columns()} format={hours} label="Agent time per day" />
      </Show>
    </Card>
  );
}

function History() {
  const [span, setSpanSignal] = createSignal(Number(readStored("insights-days")) || 30);
  const setSpan = (d: number) => {
    setSpanSignal(d);
    writeStored("insights-days", String(d));
  };
  const [report, setReport] = createSignal<Report | null>(null);
  const [repo, setRepo] = createSignal<string | null>(null);
  const [model, setModel] = createSignal<string | null>(null);
  // Twice the period, for the comparison with the one before.
  // Only the latest request counts: a switch from 7 to 30 days may answer out of order.
  let seq = 0;
  const load = () => {
    const id = ++seq;
    return getJSON<Report>(`/api/insights?days=${span() * 2}`).then((r) => id === seq && setReport(r), () => {});
  };
  createEffect(on(span, load));
  // Quick while the hub reads the transcripts the first time, then once a minute.
  let timer: number | undefined;
  let disposed = false;
  const schedule = () => {
    clearTimeout(timer);
    if (disposed) return;
    timer = window.setTimeout(
      async () => {
        if (!document.hidden) await load();
        schedule();
      },
      report()?.ready === false ? 2000 : 60_000,
    );
  };
  createEffect(on(report, schedule));
  onCleanup(() => {
    disposed = true;
    clearTimeout(timer);
  });

  const minute = createMemo(() => Math.floor(now() / 60_000));
  const untilT = () => minute() * 60;
  const sum = createMemo(() => {
    const r = report();
    return r ? summarize(r, span(), untilT(), { repo: repo(), model: model() }) : null;
  });
  const filtered = () => !!(repo() || model());

  const [hostHours, setHostHours] = useHostHours();

  return (
    <div class="flex flex-col gap-10">
      <PageSection icon={<Monitor size={16} />} title="Host" hint="How hard this machine worked" right={<HostRange hours={hostHours()} onChange={setHostHours} />}>
        <HostHistory hours={hostHours()} />
      </PageSection>
      <PageSection
        icon={<Bot size={16} />}
        title="Agents"
        hint="Tokens, limits and agent time for every Claude session"
        right={
          <div class="flex flex-wrap items-center gap-3">
            <Show when={repo()}>
              <FilterChip label={repo()!} onClear={() => setRepo(null)} />
            </Show>
            <Show when={model()}>
              <FilterChip label={label(model()!)} onClear={() => setModel(null)} />
            </Show>
            <Segmented label="Period" value={span()} onChange={setSpan} options={RANGES} />
          </div>
        }
      >
        <Show when={report()?.ready === false}>
          <div class="flex items-center gap-2 rounded-xl border border-line bg-panel px-4 py-3 text-sm text-fg-2">
            <Spinner size={14} /> Reading your Claude transcripts for the first time…
          </div>
        </Show>

        <Show
          when={sum()}
          fallback={
            <div class="grid gap-4">
              <div class="skeleton h-[84px]" />
              <div class="skeleton h-72" />
            </div>
          }
        >
          {(s) => (
            <div class="flex flex-col gap-4">
              <div class="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-line bg-line md:grid-cols-3 xl:grid-cols-6">
                <Kpi label="Tokens" value={fmt(total(s().cur.tokens))} cur={total(s().cur.tokens)} prev={total(s().prev.tokens)} span={span()} title="Input, output, cache writes and cache reads" />
                <Kpi label="Output" value={fmt(s().cur.tokens.output)} cur={s().cur.tokens.output} prev={s().prev.tokens.output} span={span()} title="Tokens the models wrote" />
                <Kpi label="API value" value={usd(s().cur.cost)} cur={s().cur.cost} prev={s().prev.cost} span={span()} title="What the tokens would cost at API list prices. A subscription is billed differently." />
                <Kpi label="Cache hits" value={pct(cacheHit(s().cur.tokens))} cur={cacheHit(s().cur.tokens)} prev={cacheHit(s().prev.tokens)} span={span()} title="Share of the prompt read from the cache: higher is cheaper and faster" />
                <Kpi label="Prompts" value={model() ? "—" : fmt(s().cur.prompts)} cur={s().cur.prompts} prev={s().prev.prompts} span={span()} title="Messages you sent" />
                <Kpi label="Sessions" value={model() ? "—" : fmt(s().cur.sessions)} cur={s().cur.sessions} prev={s().prev.sessions} span={span()} title="Claude sessions started" />
              </div>

              <TokensByDay sum={s()} span={span()} />

              <Show when={!filtered()}>
                <Limits report={report()!} until={untilT()} from={s().from} />
              </Show>

              <Models sum={s()} selected={model()} onSelect={setModel} />
              <div class="grid gap-4 lg:grid-cols-2">
                <Tools sum={s()} filtered={filtered()} />
                <Commands sum={s()} byModel={!!model()} />
              </div>
              <Repos sum={s()} selected={repo()} onSelect={setRepo} />

              <Card title="When you work" hint="Replies by weekday and hour, in your time zone">
                <Heatmap cells={s().heat} unit="replies" format={fmt} />
              </Card>

              <AgentTime span={span()} until={untilT()} />

              <div class="mt-2">
                <Activity />
              </div>

              <p class="px-1 text-xs text-fg-3">
                <Chart size={12} class="mr-1 inline -translate-y-px" />
                Read from the transcripts in ~/.claude/projects, so sessions outside jugglr count too. jugglr keeps the sums after Claude Code removes old transcripts. Cost uses
                API list prices; a subscription is billed differently.
              </p>
            </div>
          )}
        </Show>
      </PageSection>
    </div>
  );
}

export function Insights() {
  const [tab, setTabSignal] = createSignal<"now" | "history">(readStored("insights-tab") === "history" ? "history" : "now");
  const setTab = (t: "now" | "history") => {
    setTabSignal(t);
    writeStored("insights-tab", t);
  };
  return (
    <div class="mx-auto w-full max-w-6xl px-4 pb-24 pt-6 sm:px-8">
      <header class="mb-6 flex flex-wrap items-end gap-3">
        <div class="mr-auto">
          <h1 class="text-xl font-semibold tracking-[-0.02em] text-fg">Insights</h1>
          <p class="mt-0.5 text-fg-2">
            {tab() === "now" ? "What this machine and your agents do right now." : "How this machine and your agents worked over time."}
          </p>
        </div>
        <Segmented
          label="View"
          value={tab()}
          onChange={setTab}
          options={[
            ["now", "Live"],
            ["history", "History"],
          ]}
        />
      </header>
      <Show when={tab() === "now"} fallback={<History />}>
        <Now />
      </Show>
    </div>
  );
}

function FilterChip(p: { label: string; onClear: () => void }) {
  return (
    <button class="inline-flex h-8 items-center gap-1.5 rounded-lg border border-accent/40 bg-accent-soft px-2.5 text-sm font-medium text-fg hover:border-accent" onClick={p.onClear} title="Clear the filter">
      {p.label}
      <X size={12} />
    </button>
  );
}
