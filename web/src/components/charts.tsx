import { type JSX, For, Show, createMemo, createSignal, onCleanup } from "solid-js";
import { Portal } from "solid-js/web";
import { type Band, nearest, segments } from "../host";
import { niceTicks } from "../insights";
import { cls } from "../util";

/** The width of an element, kept up to date. */
function useWidth(): [(el: HTMLElement) => void, () => number] {
  const [w, setW] = createSignal(0);
  let ro: ResizeObserver | undefined;
  onCleanup(() => ro?.disconnect());
  return [
    (el) => {
      ro = new ResizeObserver(([e]) => setW(e.contentRect.width));
      ro.observe(el);
    },
    w,
  ];
}

export function Tip(p: { x: number; y: number; children: JSX.Element }) {
  // Kept inside the window: a tip near an edge would be cut off.
  const left = () => Math.min(Math.max(p.x, 130), window.innerWidth - 130);
  return (
    <Portal>
      <div
        class="pointer-events-none fixed z-50 min-w-40 max-w-64 rounded-lg border border-line-strong bg-raised px-3 py-2 text-sm shadow-float"
        style={{ left: `${left()}px`, top: `${p.y - 14}px`, transform: "translate(-50%, -100%)" }}
      >
        {p.children}
      </div>
    </Portal>
  );
}

export function TipRow(p: { color?: string; label: string; value: string; strong?: boolean }) {
  return (
    <div class={cls("flex items-center gap-2 tabular-nums", p.strong ? "mt-1 border-t border-line pt-1 font-medium text-fg" : "text-fg-2")}>
      <Show when={p.color}>
        <span class="inline-block size-2 shrink-0 rounded-sm" style={{ background: p.color }} />
      </Show>
      <span class="min-w-0 flex-1 truncate">{p.label}</span>
      <span class="text-fg">{p.value}</span>
    </div>
  );
}

export function Swatch(p: { color: string; class?: string }) {
  return <span class={cls("inline-block size-2.5 shrink-0 rounded-[3px]", p.class)} style={{ background: p.color }} />;
}

const GUTTER = 44;
const AXIS = 22;

/** A path for a bar with rounded top corners. */
function topRounded(x: number, y: number, w: number, h: number, r: number): string {
  r = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

export interface Column {
  label: string;
  title: string;
  parts: { name: string; color: string; value: number }[];
}

/** Stacked bars over time, one column per day, with a tooltip per column. */
export function StackedBars(p: { columns: Column[]; format: (n: number) => string; height?: number; label: string }) {
  const [ref, width] = useWidth();
  const [hover, setHover] = createSignal<{ i: number; x: number; y: number } | null>(null);
  const height = () => p.height ?? 220;
  const plotH = () => height() - AXIS - 8;
  const sums = createMemo(() => p.columns.map((c) => c.parts.reduce((s, x) => s + x.value, 0)));
  const ticks = createMemo(() => niceTicks(Math.max(...sums(), 0)));
  const max = () => ticks()[ticks().length - 1] || 1;
  const area = () => Math.max(0, width() - GUTTER);
  const slotW = () => area() / Math.max(1, p.columns.length);
  const barW = () => Math.max(2, Math.min(28, slotW() * 0.66));
  const y = (v: number) => 8 + plotH() - (v / max()) * plotH();
  const labelEvery = () => Math.max(1, Math.ceil(p.columns.length / Math.max(1, Math.floor(area() / 52))));

  return (
    <div ref={ref} class="relative w-full select-none" onMouseLeave={() => setHover(null)}>
      <Show when={width() > 0}>
        <svg width={width()} height={height()} role="img" aria-label={p.label} class="block overflow-visible">
          <For each={ticks()}>
            {(t) => (
              <g>
                <line x1={GUTTER} x2={width()} y1={y(t)} y2={y(t)} stroke="var(--line)" stroke-dasharray={t ? "2 3" : undefined} />
                <text x={GUTTER - 8} y={y(t)} dy="0.32em" text-anchor="end" class="fill-fg-3 text-xs tabular-nums">
                  {p.format(t)}
                </text>
              </g>
            )}
          </For>
          <For each={p.columns}>
            {(c, i) => {
              const x = () => GUTTER + i() * slotW() + (slotW() - barW()) / 2;
              const segs = createMemo(() => {
                let base = 0;
                const out: { y: number; h: number; color: string }[] = [];
                for (const part of c.parts) {
                  if (part.value <= 0) continue;
                  const top = base + part.value;
                  out.push({ y: y(top), h: y(base) - y(top), color: part.color });
                  base = top;
                }
                return out;
              });
              const dim = () => hover() !== null && hover()!.i !== i();
              return (
                <g class="transition-opacity duration-150" opacity={dim() ? 0.4 : 1}>
                  <For each={segs()}>
                    {(s, k) => {
                      const top = () => k() === segs().length - 1;
                      // A 2px gap of surface between stacked segments.
                      return (
                        <Show when={top()} fallback={<rect x={x()} y={s.y + 2} width={barW()} height={Math.max(0, s.h - 2)} fill={s.color} />}>
                          <path d={topRounded(x(), s.y, barW(), s.h, 4)} fill={s.color} />
                        </Show>
                      );
                    }}
                  </For>
                  <Show when={(p.columns.length - 1 - i()) % labelEvery() === 0}>
                    <text x={x() + barW() / 2} y={height() - 6} text-anchor="middle" class="fill-fg-3 text-xs tabular-nums">
                      {c.label}
                    </text>
                  </Show>
                  <rect
                    x={GUTTER + i() * slotW()}
                    y={0}
                    width={slotW()}
                    height={height() - AXIS}
                    fill="transparent"
                    onMouseMove={(e) => setHover({ i: i(), x: e.clientX, y: e.clientY })}
                  />
                </g>
              );
            }}
          </For>
        </svg>
      </Show>
      <Show when={hover()}>
        {(h) => {
          const c = () => p.columns[h().i];
          return (
            <Tip x={h().x} y={h().y}>
              <div class="mb-1 font-medium text-fg">{c().title}</div>
              <For each={[...c().parts].reverse().filter((x) => x.value > 0)} fallback={<div class="text-fg-3">Nothing</div>}>
                {(x) => <TipRow color={x.color} label={x.name} value={p.format(x.value)} />}
              </For>
              <Show when={c().parts.filter((x) => x.value > 0).length > 1}>
                <TipRow label="Total" value={p.format(sums()[h().i])} strong />
              </Show>
            </Tip>
          );
        }}
      </Show>
    </div>
  );
}

export interface StepSeries {
  name: string;
  color: string;
  /** [time, value], sorted; a value holds until the next point. */
  points: [number, number][];
}

/** Percentages over time as step lines on one 0–100 axis, with a crosshair. */
export function StepLines(p: { from: number; until: number; series: StepSeries[]; ticks: { t: number; label: string }[]; height?: number; label: string }) {
  const [ref, width] = useWidth();
  const [hover, setHover] = createSignal<{ t: number; x: number; y: number } | null>(null);
  const height = () => p.height ?? 180;
  const plotH = () => height() - AXIS - 8;
  const area = () => Math.max(1, width() - GUTTER - 6);
  const x = (t: number) => GUTTER + ((t - p.from) / (p.until - p.from)) * area();
  const y = (v: number) => 8 + plotH() - (Math.min(100, Math.max(0, v)) / 100) * plotH();
  const path = (s: StepSeries) => {
    const pts = s.points.filter(([t]) => t <= p.until);
    if (!pts.length) return "";
    // The value at the start of the window comes from the last point before it.
    const before = pts.filter(([t]) => t < p.from).pop();
    const inside = pts.filter(([t]) => t >= p.from);
    const start = before ? [[p.from, before[1]] as [number, number], ...inside] : inside;
    if (!start.length) return "";
    let d = `M${x(start[0][0])},${y(start[0][1])}`;
    for (const [t, v] of start.slice(1)) d += `H${x(t)}V${y(v)}`;
    return d + `H${x(p.until)}`;
  };
  const valueAt = (s: StepSeries, t: number) => {
    let v: number | null = null;
    for (const [pt, pv] of s.points) {
      if (pt > t) break;
      v = pv;
    }
    return v;
  };
  const last = (s: StepSeries) => s.points[s.points.length - 1];
  const move = (e: MouseEvent) => {
    const r = (e.currentTarget as SVGElement).getBoundingClientRect();
    const px = Math.min(Math.max(e.clientX - r.left, GUTTER), GUTTER + area());
    setHover({ t: p.from + ((px - GUTTER) / area()) * (p.until - p.from), x: e.clientX, y: e.clientY });
  };
  const when = (t: number) => new Date(t * 1000).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

  return (
    <div ref={ref} class="relative w-full select-none" onMouseLeave={() => setHover(null)}>
      <Show when={width() > 0}>
        <svg width={width()} height={height()} role="img" aria-label={p.label} class="block overflow-visible" onMouseMove={move}>
          <For each={[0, 25, 50, 75, 100]}>
            {(v) => (
              <g>
                <line x1={GUTTER} x2={width()} y1={y(v)} y2={y(v)} stroke="var(--line)" stroke-dasharray={v ? "2 3" : undefined} />
                <text x={GUTTER - 8} y={y(v)} dy="0.32em" text-anchor="end" class="fill-fg-3 text-xs tabular-nums">
                  {v}%
                </text>
              </g>
            )}
          </For>
          <For each={p.ticks}>
            {(t) => (
              <text x={x(t.t)} y={height() - 6} text-anchor="middle" class="fill-fg-3 text-xs tabular-nums">
                {t.label}
              </text>
            )}
          </For>
          <For each={p.series}>
            {(s) => (
              <>
                <path d={path(s)} fill="none" stroke={s.color} stroke-width="2" stroke-linejoin="round" />
                <Show when={last(s) && last(s)[0] <= p.until}>
                  <circle cx={x(p.until)} cy={y(last(s)[1])} r="4" fill={s.color} stroke="var(--panel)" stroke-width="2" />
                </Show>
              </>
            )}
          </For>
          <Show when={hover()}>
            {(h) => (
              <>
                <line x1={x(h().t)} x2={x(h().t)} y1={8} y2={8 + plotH()} stroke="var(--fg-3)" stroke-dasharray="3 3" />
                <For each={p.series}>
                  {(s) => (
                    <Show when={valueAt(s, h().t)} keyed>
                      {(v) => <circle cx={x(h().t)} cy={y(v)} r="4" fill={s.color} stroke="var(--panel)" stroke-width="2" />}
                    </Show>
                  )}
                </For>
              </>
            )}
          </Show>
        </svg>
      </Show>
      <Show when={hover()}>
        {(h) => (
          <Tip x={h().x} y={h().y}>
            <div class="mb-1 font-medium text-fg">{when(h().t)}</div>
            <For each={p.series}>
              {(s) => {
                const v = () => valueAt(s, h().t);
                return <TipRow color={s.color} label={s.name} value={v() === null ? "—" : `${Math.round(v()!)}%`} />;
              }}
            </For>
          </Tip>
        )}
      </Show>
    </div>
  );
}

export interface BandSeries {
  name: string;
  color: string;
  /** Sorted; the band reaches from the mean up to the peak. */
  points: Band[];
  /** Draw the mean only. */
  flat?: boolean;
}

/** Means over time as lines, peaks as a band above them, with gaps where no data is. */
export function BandChart(p: {
  from: number;
  until: number;
  step: number;
  series: BandSeries[];
  max: number;
  format: (v: number) => string;
  ticks: { t: number; label: string }[];
  /** A dashed line, such as the number of cores on a load chart. */
  limit?: { value: number; label: string };
  rows?: (t: number) => JSX.Element;
  height?: number;
  label: string;
}) {
  const [ref, width] = useWidth();
  const [hover, setHover] = createSignal<{ t: number; x: number; y: number } | null>(null);
  const height = () => p.height ?? 180;
  const plotH = () => height() - AXIS - 8;
  const area = () => Math.max(1, width() - GUTTER - 6);
  const yTicks = createMemo(() => niceTicks(Math.max(p.max, p.limit?.value ?? 0), height() < 120 ? 2 : 4));
  const top = () => yTicks()[yTicks().length - 1] || 1;
  const x = (t: number) => GUTTER + ((t - p.from) / (p.until - p.from)) * area();
  // A point covers its whole step; it sits in the middle of it.
  const xm = (t: number) => x(t + p.step / 2);
  const y = (v: number) => 8 + plotH() - (Math.min(top(), Math.max(0, v)) / top()) * plotH();
  const paths = (s: BandSeries) =>
    segments(s.points, p.step).map((run) => {
      const line = run.map(([t, v], i) => `${i ? "L" : "M"}${xm(t).toFixed(1)},${y(v).toFixed(1)}`).join("");
      const up = run.map(([t, , m], i) => `${i ? "L" : "M"}${xm(t).toFixed(1)},${y(m).toFixed(1)}`).join("");
      const down = [...run].reverse().map(([t, v]) => `L${xm(t).toFixed(1)},${y(v).toFixed(1)}`).join("");
      return { line, band: s.flat ? "" : `${up}${down}Z`, dot: run.length === 1 ? run[0] : null };
    });
  const move = (e: MouseEvent) => {
    const r = (e.currentTarget as SVGElement).getBoundingClientRect();
    const px = Math.min(Math.max(e.clientX - r.left, GUTTER), GUTTER + area());
    setHover({ t: p.from + ((px - GUTTER) / area()) * (p.until - p.from), x: e.clientX, y: e.clientY });
  };
  // Every n-th label, so that labels on a narrow chart do not run into each other.
  const xTicks = () => {
    const every = Math.max(1, Math.ceil((p.ticks.length * 72) / area()));
    return p.ticks.filter((_, i) => i % every === 0);
  };
  const at = (s: BandSeries, t: number) => nearest(s.points, t - p.step / 2, p.step);
  const when = (t: number) => new Date(t * 1000).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const value = (s: BandSeries, pt: Band | null) => (!pt ? "No data" : s.flat ? p.format(pt[1]) : `${p.format(pt[1])} · peak ${p.format(pt[2])}`);

  return (
    <div ref={ref} class="relative w-full select-none" onMouseLeave={() => setHover(null)}>
      <Show when={width() > 0}>
        <svg width={width()} height={height()} role="img" aria-label={p.label} class="block overflow-visible" onMouseMove={move}>
          <For each={yTicks()}>
            {(v) => (
              <g>
                <line x1={GUTTER} x2={width()} y1={y(v)} y2={y(v)} stroke="var(--line)" stroke-dasharray={v ? "2 3" : undefined} />
                <text x={GUTTER - 8} y={y(v)} dy="0.32em" text-anchor="end" class="fill-fg-3 text-xs tabular-nums">
                  {p.format(v)}
                </text>
              </g>
            )}
          </For>
          <Show when={p.limit}>
            {(l) => (
              <g>
                <line x1={GUTTER} x2={width()} y1={y(l().value)} y2={y(l().value)} stroke="var(--fg-3)" stroke-dasharray="6 4" />
                <text x={width() - 4} y={y(l().value) - 5} text-anchor="end" class="fill-fg-3 text-xs">
                  {l().label}
                </text>
              </g>
            )}
          </Show>
          <For each={xTicks()}>
            {(t) => (
              <text x={x(t.t)} y={height() - 6} text-anchor="middle" class="fill-fg-3 text-xs tabular-nums">
                {t.label}
              </text>
            )}
          </For>
          <For each={p.series}>
            {(s) => (
              <For each={paths(s)}>
                {(d) => (
                  <>
                    <Show when={d.band}>
                      <path d={d.band} fill={`color-mix(in oklab, ${s.color} 22%, transparent)`} />
                    </Show>
                    <path d={d.line} fill="none" stroke={s.color} stroke-width="1.75" stroke-linejoin="round" />
                    <Show when={d.dot}>{(pt) => <circle cx={xm(pt()[0])} cy={y(pt()[1])} r="2.5" fill={s.color} />}</Show>
                  </>
                )}
              </For>
            )}
          </For>
          <Show when={hover()}>
            {(h) => (
              <>
                <line x1={x(h().t)} x2={x(h().t)} y1={8} y2={8 + plotH()} stroke="var(--fg-3)" stroke-dasharray="3 3" />
                <For each={p.series}>
                  {(s) => (
                    <Show when={at(s, h().t)} keyed>
                      {(pt) => <circle cx={xm(pt[0])} cy={y(pt[1])} r="4" fill={s.color} stroke="var(--panel)" stroke-width="2" />}
                    </Show>
                  )}
                </For>
              </>
            )}
          </Show>
        </svg>
      </Show>
      <Show when={hover()}>
        {(h) => (
          <Tip x={h().x} y={h().y}>
            <div class="mb-1 font-medium text-fg">{when(h().t)}</div>
            <For each={p.series}>{(s) => <TipRow color={s.color} label={s.name} value={value(s, at(s, h().t))} />}</For>
            {p.rows?.(h().t)}
          </Tip>
        )}
      </Show>
    </div>
  );
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Weekday by hour of day, darker for more. */
export function Heatmap(p: { cells: number[][]; unit: string; format: (n: number) => string }) {
  const [hover, setHover] = createSignal<{ d: number; h: number; x: number; y: number } | null>(null);
  const max = createMemo(() => Math.max(1, ...p.cells.flat()));
  const fill = (v: number) => (v ? `color-mix(in oklab, var(--series-1) ${Math.round(18 + 82 * Math.sqrt(v / max()))}%, var(--hover))` : "var(--hover)");
  return (
    <div class="w-full select-none overflow-x-auto" onMouseLeave={() => setHover(null)}>
      <div class="grid min-w-[440px] gap-[3px]" style={{ "grid-template-columns": "2.25rem repeat(24, minmax(0, 1fr))" }}>
        <div />
        <For each={Array.from({ length: 24 }, (_, h) => h)}>
          {(h) => <div class="pb-1 text-center text-xs tabular-nums text-fg-3">{h % 3 === 0 ? String(h).padStart(2, "0") : ""}</div>}
        </For>
        <For each={p.cells}>
          {(row, d) => (
            <>
              <div class="flex items-center text-xs text-fg-3">{WEEKDAYS[d()]}</div>
              <For each={row}>
                {(v, h) => (
                  <div
                    class={cls("h-5 rounded-[3px] transition-[outline] duration-100 sm:h-6", hover()?.d === d() && hover()?.h === h() && "outline-2 outline-fg/40")}
                    style={{ background: fill(v) }}
                    onMouseMove={(e) => setHover({ d: d(), h: h(), x: e.clientX, y: e.clientY })}
                  />
                )}
              </For>
            </>
          )}
        </For>
      </div>
      <div class="mt-2 flex items-center justify-end gap-1.5 text-xs text-fg-3">
        Less
        <For each={[0, 0.1, 0.35, 0.65, 1]}>{(f) => <span class="inline-block size-2.5 rounded-[3px]" style={{ background: fill(f * max()) }} />}</For>
        More
      </div>
      <Show when={hover()}>
        {(h) => (
          <Tip x={h().x} y={h().y}>
            <div class="font-medium text-fg">
              {WEEKDAYS[h().d]} {String(h().h).padStart(2, "0")}:00–{String(h().h + 1).padStart(2, "0")}:00
            </div>
            <div class="tabular-nums text-fg-2">
              {p.format(p.cells[h().d][h().h])} {p.unit}
            </div>
          </Tip>
        )}
      </Show>
    </div>
  );
}

/** A thin bar for a share of the largest value, under or beside a table row. */
export function ShareBar(p: { value: number; max: number; color?: string; class?: string }) {
  return (
    <div class={cls("h-1.5 overflow-hidden rounded-full bg-hover", p.class)}>
      <div class="h-full rounded-full transition-[width] duration-500" style={{ width: `${p.max ? Math.max(1, (p.value / p.max) * 100) : 0}%`, background: p.color ?? "var(--series-1)" }} />
    </div>
  );
}
