import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import { getJSON } from "../api";
import { type HostHistory as Data, type HostPoint, peaks, timeTicks, working } from "../host";
import { bytes } from "../now";
import { readStored, writeStored } from "../store";
import { BandChart, TipRow } from "./charts";
import { Tile } from "./Now";
import { Segmented } from "./Settings";
import { Card } from "./ui";

const RANGES: [number, string][] = [
  [24, "24 hours"],
  [168, "7 days"],
  [720, "30 days"],
];

interface Timeline {
  lanes: { spans: [number, number, string][] }[];
}

const GB = 1024 ** 3;
const pct = (n: number) => `${Math.round(n)}%`;
const when = (t: number) => new Date(t * 1000).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const stepName = (s: number) => (s === 60 ? "minute" : s < 3600 ? `${s / 60} minutes` : `${s / 3600} hours`);

export function useHostHours() {
  const [hours, setSignal] = createSignal(RANGES.find(([h]) => h === Number(readStored("host-hours")))?.[0] ?? 24);
  const set = (h: number) => {
    setSignal(h);
    writeStored("host-hours", String(h));
  };
  return [hours, set] as const;
}

export function HostRange(p: { hours: number; onChange: (h: number) => void }) {
  return <Segmented label="Period" value={p.hours} onChange={p.onChange} options={RANGES} />;
}

export function HostHistory(p: { hours: number }) {
  const [data, setData] = createSignal<Data | null>(null);
  const [agents, setAgents] = createSignal<Timeline | null>(null);
  let seq = 0;
  const load = () => {
    const id = ++seq;
    getJSON<Data>(`/api/host-history?hours=${p.hours}`).then((d) => id === seq && setData(d), () => {});
    getJSON<Timeline>(`/api/timeline?hours=${p.hours}`).then((d) => id === seq && setAgents(d), () => {});
  };
  createEffect(on(() => p.hours, load));
  const timer = setInterval(() => !document.hidden && load(), 60_000);
  onCleanup(() => clearInterval(timer));

  const pts = () => data()?.points ?? [];
  const busy = createMemo(() => {
    const d = data();
    const t = agents();
    return d && t ? working(t.lanes.flatMap((l) => l.spans), d.from, d.until, d.step) : [];
  });
  // Points start on whole steps, as do the steps of `busy`.
  const busyAt = (t: number) => busy().find(([b]) => b <= t && t < b + data()!.step)?.[1] ?? null;
  const pointAt = (t: number) => pts().find(([q]) => q <= t && t < q + data()!.step);
  const ticks = createMemo(() => (data() ? timeTicks(data()!.from, data()!.until) : []));
  const memTotal = () => Math.max(0, ...pts().map((q) => q[7]));
  const summary = createMemo(() => {
    const list = pts();
    const d = data();
    if (!list.length || !d) return null;
    const highest = (i: 2 | 4 | 6) => list.reduce((a, b) => (b[i] > a[i] ? b : a));
    return {
      cpu: list.reduce((a, q) => a + q[1], 0) / list.length,
      cpuPeak: highest(2),
      mem: list.reduce((a, q) => a + q[3], 0) / list.length,
      memPeak: highest(4),
      loadPeak: highest(6),
      covered: Math.min(1, (list.length * d.step) / (d.until - d.from)),
    };
  });
  const cpuRows = (t: number) => {
    const q = pointAt(t);
    const b = busyAt(t);
    return (
      <>
        <Show when={q?.[8]}>
          <TipRow label={`Busiest: ${q![8]}`} value={pct(q![9] ?? 0)} />
        </Show>
        <Show when={b !== null}>
          <TipRow color="var(--working)" label="Agents working" value={b!.toFixed(1)} />
        </Show>
      </>
    );
  };

  return (
    <Show when={data()} fallback={<div class="skeleton h-72" />}>
      {(d) => (
        <Show
          when={summary()}
          fallback={
            <p class="rounded-xl border border-dashed border-line px-4 py-8 text-center text-sm text-fg-3">
              {d().first ? "The hub did not run in this period." : "jugglr records the load of this machine from now on, once a minute while the hub runs. Look again in a few minutes."}
            </p>
          }
        >
          {(s) => (
            <div class="flex flex-col gap-4">
              <div class="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-line bg-line xl:grid-cols-4">
                <Tile label="Mean CPU" value={pct(s().cpu)} sub={s().covered < 0.95 ? `${pct(s().covered * 100)} of the period recorded` : undefined} title="Share of all cores in use, over the time the hub recorded" />
                <Tile label="Peak CPU" value={pct(s().cpuPeak[2])} sub={when(s().cpuPeak[0])} />
                <Tile label="Mean memory" value={bytes(s().mem)} sub={`peak ${bytes(s().memPeak[4])} of ${bytes(memTotal())}`} />
                <Tile label="Peak load" value={s().loadPeak[6].toFixed(2)} sub={`${d().cores} cores · ${when(s().loadPeak[0])}`} />
              </div>

              <Card title="CPU" hint={`Share of all cores. The line is the mean per ${stepName(d().step)}; the band reaches up to the peak.`}>
                <BandChart
                  from={d().from}
                  until={d().until}
                  step={d().step}
                  max={100}
                  format={pct}
                  ticks={ticks()}
                  series={[{ name: "CPU", color: "var(--series-1)", points: pts().map((q) => [q[0], q[1], q[2]]) }]}
                  rows={cpuRows}
                  label="CPU use over time"
                />
                <div class="mb-1 mt-4 text-sm text-fg-2">Agents working, for comparison</div>
                <BandChart
                  from={d().from}
                  until={d().until}
                  step={d().step}
                  max={Math.max(1, ...busy().map((b) => b[1]))}
                  format={(v) => String(+v.toFixed(1))}
                  ticks={ticks()}
                  height={100}
                  series={[{ name: "Agents working", color: "var(--working)", flat: true, points: busy().map(([t, v]) => [t, v, v]) }]}
                  label="Agents working over time"
                />
              </Card>

              <div class="grid gap-4 lg:grid-cols-2">
                <Card title="Memory" hint="Memory in use">
                  <BandChart
                    from={d().from}
                    until={d().until}
                    step={d().step}
                    max={memTotal() / GB}
                    format={(v) => `${+v.toFixed(1)} GB`}
                    ticks={ticks()}
                    series={[{ name: "Memory", color: "var(--series-2)", points: pts().map((q) => [q[0], q[3] / GB, q[4] / GB]) }]}
                    label="Memory use over time"
                  />
                </Card>
                <Card title="Load" hint="Processes that run or wait to run">
                  <BandChart
                    from={d().from}
                    until={d().until}
                    step={d().step}
                    max={Math.max(...pts().map((q) => q[6]))}
                    format={(v) => String(+v.toFixed(1))}
                    limit={{ value: d().cores, label: `${d().cores} cores` }}
                    ticks={ticks()}
                    series={[{ name: "Load", color: "var(--series-3)", points: pts().map((q) => [q[0], q[5], q[6]]) }]}
                    label="Load over time"
                  />
                </Card>
              </div>

              <Peaks points={pts()} step={d().step} busyAt={busyAt} />

              <p class="px-1 text-xs text-fg-3">
                Recorded once a minute while the jugglr hub runs, and kept for 30 days. Gaps are times when the hub did not run.
                {d().first ? ` First record ${when(d().first!)}.` : ""}
              </p>
            </div>
          )}
        </Show>
      )}
    </Show>
  );
}

function Peaks(p: { points: HostPoint[]; step: number; busyAt: (t: number) => number | null }) {
  const list = createMemo(() => peaks(p.points, 8, Math.max(1800, p.step * 3)));
  return (
    <Card title="Busiest moments" hint="The highest CPU peaks, and the process that used the most CPU then. 100% for a process is one full core.">
      <div class="-mx-1 overflow-x-auto">
        <table class="w-full min-w-[36rem] table-fixed text-sm">
          <thead class="text-left text-xs text-fg-3">
            <tr>
              <th class="px-1 pb-2 font-medium">When</th>
              <th class="w-20 px-1 pb-2 text-right font-medium">Peak CPU</th>
              <th class="w-20 px-1 pb-2 text-right font-medium">Mean CPU</th>
              <th class="w-[35%] px-1 pb-2 font-medium">Busiest process</th>
              <th class="w-28 px-1 pb-2 text-right font-medium">Agents working</th>
            </tr>
          </thead>
          <tbody>
            <For each={list()}>
              {(q) => (
                <tr class="border-t border-line/60">
                  <td class="px-1 py-1.5 tabular-nums text-fg-2">{when(q[0])}</td>
                  <td class="px-1 py-1.5 text-right tabular-nums text-fg">{pct(q[2])}</td>
                  <td class="px-1 py-1.5 text-right tabular-nums text-fg-2">{pct(q[1])}</td>
                  <td class="truncate px-1 py-1.5">
                    <Show when={q[8]} fallback={<span class="text-fg-3">—</span>}>
                      <span class="font-mono text-fg">{q[8]}</span>
                      <span class="ml-2 tabular-nums text-fg-3">{pct(q[9] ?? 0)}</span>
                    </Show>
                  </td>
                  <td class="px-1 py-1.5 text-right tabular-nums text-fg-2">{p.busyAt(q[0])?.toFixed(1) ?? "—"}</td>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </div>
    </Card>
  );
}
