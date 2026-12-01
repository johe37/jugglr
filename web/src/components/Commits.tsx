import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, type JSX } from "solid-js";
import { Portal } from "solid-js/web";
import { getJSON, type Branches, type Commit, type Workspace } from "../api";
import { act, agentLabel, ask, copy, hasAgent, openDiff, toast } from "../store";
import { COLORS, emptyGraph, graph, type GraphRow, type GraphState } from "../graph";
import { pickPrompt } from "../prompts";
import { cls } from "../util";
import { Archive, ArrowDown, ArrowUp, Branch, Check, Chevron, ChevronDown, Copy, FileDiff, Menu, Refresh, Rename, Search, Juggle, Trash, Undo, X } from "./icons";
import { askNew } from "./ChangesReview";
import { Ago, SectionTitle, Spinner } from "./ui";

const PAGE = 50;

type Ref = [kind: string, name: string];

interface Page {
  commits: Commit[];
  more: boolean;
  base?: string | null;
  /** First-parent commits on the branch that base lacks, and the other way round. */
  ahead?: number;
  behind?: number;
  error?: string;
}

export const FILE_TONE: Record<string, string> = { M: "text-waiting", A: "text-add", D: "text-del", R: "text-working" };

const REF_TONE: Record<string, string> = {
  head: "bg-accent-soft text-accent",
  local: "bg-hover text-fg-2",
  remote: "bg-hover text-fg-3",
  tag: "bg-hover text-fg-2",
};

/** A branch and its remote twin on the same commit show as one chip, with the remotes named after it. */
function chips(refs: Ref[]): { ref: Ref; remotes: string[] }[] {
  const local = new Set(refs.filter(([k]) => k === "head" || k === "local").map(([, n]) => n));
  const twin = (r: Ref) => r[0] === "remote" && local.has(r[1].slice(r[1].indexOf("/") + 1));
  return refs
    .filter((r) => !twin(r))
    .map((ref) => ({
      ref,
      remotes: ref[0] === "head" || ref[0] === "local" ? refs.filter((r) => twin(r) && r[1].slice(r[1].indexOf("/") + 1) === ref[1]).map(([, n]) => n.slice(0, n.indexOf("/"))) : [],
    }));
}

const LANE = 10;
/** The node is level with the title's middle. */
const NODE_Y = 13;
const BEND = NODE_Y + 12;
const LANE_COLOR = ["var(--accent)", "var(--working)", "var(--idle)", "var(--waiting)", "var(--danger)"];
if (LANE_COLOR.length !== COLORS) throw new Error("LANE_COLOR must have COLORS entries");

/** One row's part of the graph. Its lanes stretch down to the row's bottom, however tall the row grows. */
function GraphCell(p: { row: GraphRow; cols: number; merge: boolean; title?: string }) {
  const x = (col: number) => col * LANE + LANE / 2 + 1;
  const stroke = (l: { color: number; dim: boolean }) => ({ stroke: LANE_COLOR[l.color], "stroke-opacity": l.dim ? 0.35 : 1 });
  const curve = (x1: number, y1: number, x2: number, y2: number) => `M${x1} ${y1}C${x1} ${(y1 + y2) / 2} ${x2} ${(y1 + y2) / 2} ${x2} ${y2}`;
  return (
    <div class="relative shrink-0" style={{ width: `${p.cols * LANE + 2}px` }} aria-hidden="true">
      <svg class="absolute inset-0 h-full w-full" fill="none" stroke-width="1.5">
        <For each={p.row.through}>{(l) => <line x1={x(l.from)} y1="0" x2={x(l.to)} y2="100%" style={stroke(l)} />}</For>
        <For each={p.row.into}>{(l) => <path d={curve(x(l.from), 0, x(l.to), NODE_Y)} style={stroke(l)} />}</For>
        <For each={p.row.out}>
          {(l) =>
            l.from === l.to ? (
              <line x1={x(l.from)} y1={NODE_Y} x2={x(l.to)} y2="100%" style={stroke(l)} />
            ) : (
              <>
                <path d={curve(x(l.from), NODE_Y, x(l.to), BEND)} style={stroke(l)} />
                <line x1={x(l.to)} y1={BEND} x2={x(l.to)} y2="100%" style={stroke(l)} />
              </>
            )
          }
        </For>
        <circle cx={x(p.row.col)} cy={NODE_Y} r={p.merge ? 4 : 3.5} fill={p.merge ? "var(--panel)" : LANE_COLOR[p.row.color]} stroke={LANE_COLOR[p.row.color]} opacity={p.row.dim ? 0.45 : 1}>
          <Show when={p.title}>
            <title>{p.title}</title>
          </Show>
        </circle>
      </svg>
    </div>
  );
}

/** A list fixed to the screen at a point, so the scrolling side panel never cuts it off. */
/** anchor is the button that opens it: a press there must not close it just before the click opens it again. */
export function Popup(p: { at: { x: number; y: number }; anchor?: HTMLElement; onClose: () => void; class?: string; children: JSX.Element }) {
  let el: HTMLDivElement | undefined;
  const outside = (e: MouseEvent) => {
    const t = e.target as Node;
    if (!el?.contains(t) && !p.anchor?.contains(t)) p.onClose();
  };
  const key = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    p.onClose();
  };
  document.addEventListener("mousedown", outside);
  window.addEventListener("keydown", key, true);
  window.addEventListener("resize", p.onClose);
  onCleanup(() => {
    document.removeEventListener("mousedown", outside);
    window.removeEventListener("keydown", key, true);
    window.removeEventListener("resize", p.onClose);
  });
  const [pos, setPos] = createSignal(p.at);
  // Keep it on the screen.
  queueMicrotask(() => {
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({ x: Math.max(8, Math.min(p.at.x, window.innerWidth - r.width - 8)), y: Math.max(8, Math.min(p.at.y, window.innerHeight - r.height - 8)) });
  });
  return (
    <Portal>
      <div
        ref={el}
        class={cls("fixed z-[60] rounded-xl border border-line-strong bg-raised p-1 shadow-float animate-pop-in", p.class)}
        style={{ left: `${pos().x}px`, top: `${pos().y}px` }}
      >
        {p.children}
      </div>
    </Portal>
  );
}

export function MenuItem(p: { icon?: JSX.Element; label: string; run: () => void; close: () => void }) {
  return (
    <button
      role="menuitem"
      class="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-base text-fg outline-none hover:bg-hover focus:bg-hover"
      onClick={() => (p.close(), p.run())}
    >
      <span class="grid w-4 place-items-center text-fg-3">{p.icon}</span>
      <span class="flex-1">{p.label}</span>
    </button>
  );
}

function BranchPicker(p: { path: string; at: { x: number; y: number; width: number }; anchor: HTMLElement; current: string | null; onPick: (ref: string | null) => void; onClose: () => void }) {
  const [data, setData] = createSignal<Branches | null>(null);
  const [query, setQuery] = createSignal("");
  const [sel, setSel] = createSignal(0);
  getJSON<Branches>(`/api/branches?path=${encodeURIComponent(p.path)}`).then(setData, (e) => toast(`Could not list branches: ${(e as Error).message}`, true));
  const items = createMemo(() => {
    const q = query().trim().toLowerCase();
    const all: { ref: string | null; name: string; kind: string }[] = [{ ref: null, name: "Checked-out branch", kind: "head" }];
    for (const [kind, name, ref] of data()?.branches ?? []) all.push({ ref, name, kind });
    return q ? all.filter((b) => b.ref && b.name.toLowerCase().includes(q)) : all;
  });
  createEffect(on(query, () => setSel(0)));
  let list: HTMLDivElement | undefined;
  createEffect(() => list?.querySelector(`[data-i="${sel()}"]`)?.scrollIntoView({ block: "nearest" }));
  const pick = (ref: string | null) => (p.onPick(ref), p.onClose());
  const key = (e: KeyboardEvent) => {
    const n = items().length;
    if (e.key === "ArrowDown") setSel((i) => (i + 1) % n);
    else if (e.key === "ArrowUp") setSel((i) => (i - 1 + n) % n);
    else if (e.key === "Enter") items()[sel()] && pick(items()[sel()].ref);
    else return;
    e.preventDefault();
  };
  return (
    <Popup at={p.at} anchor={p.anchor} onClose={p.onClose} class="flex max-h-[60vh] flex-col">
      <div style={{ width: `${Math.max(p.at.width, 256)}px` }} class="flex min-h-0 flex-col">
        <input
          ref={(el) => queueMicrotask(() => el.focus())}
          value={query()}
          onInput={(e) => setQuery(e.currentTarget.value)}
          onKeyDown={key}
          placeholder="Filter branches"
          aria-label="Filter branches"
          class="m-1 h-7 rounded-md border border-line-strong bg-bg px-2 text-sm outline-none placeholder:text-fg-3 focus:border-accent/60"
        />
        <div ref={list} role="listbox" class="min-h-0 flex-1 overflow-y-auto">
          <Show when={data()} fallback={<div class="grid place-items-center py-4 text-fg-3"><Spinner /></div>}>
            <For each={items()} fallback={<div class="px-2.5 py-2 text-sm text-fg-3">No branch matches</div>}>
              {(b, i) => (
                <button
                  role="option"
                  data-i={i()}
                  aria-selected={sel() === i()}
                  class={cls("flex w-full items-center gap-2 rounded-lg px-2.5 py-1 text-left text-sm", sel() === i() ? "bg-hover text-fg" : "text-fg-2")}
                  onMouseMove={() => setSel(i())}
                  onClick={() => pick(b.ref)}
                >
                  <span class={cls("w-12 shrink-0 text-xs", b.kind === "remote" ? "text-working" : "text-fg-3")}>{b.kind === "head" ? "" : b.kind}</span>
                  <span class={cls("min-w-0 flex-1 truncate", b.kind !== "head" && "font-mono")}>{b.name}</span>
                  <Show when={b.ref === p.current}>
                    <Check size={13} class="shrink-0 text-accent" />
                  </Show>
                </button>
              )}
            </For>
          </Show>
        </div>
      </div>
    </Popup>
  );
}

/** The workspace whose side panel should start amending its last commit. */
export const [amendFor, setAmendFor] = createSignal<string | null>(null);

export function Commits(p: { ws: Workspace }) {
  const [rev, setRev] = createSignal<string | null>(null);
  const [showBehind, setShowBehind] = createSignal(false);
  const [behind, setBehind] = createSignal<Page | null>(null);
  const [search, setSearch] = createSignal("");
  const [query, setQuery] = createSignal("");
  const [searching, setSearching] = createSignal(false);
  const [items, setItems] = createSignal<Commit[]>([]);
  const [page, setPage] = createSignal<Omit<Page, "commits">>({ more: false });
  const [loading, setLoading] = createSignal(false);
  const [open, setOpen] = createSignal<Set<string>>(new Set());
  const [files, setFiles] = createSignal<Record<string, [string, string][] | undefined>>({});
  const [picker, setPicker] = createSignal<{ x: number; y: number; width: number } | null>(null);
  const [menu, setMenu] = createSignal<{ x: number; y: number; c: Commit } | null>(null);

  let timer: number | undefined;
  createEffect(on(search, (s) => (clearTimeout(timer), (timer = window.setTimeout(() => setQuery(s.trim()), 250)))));
  onCleanup(() => clearTimeout(timer));

  createEffect(
    on(
      () => p.ws.path,
      () => {
        setRev(null);
        setSearch("");
        setSearching(false);
        setOpen(new Set<string>());
        setFiles({});
      },
      { defer: true },
    ),
  );

  // Strings, so a state update that leaves them the same does not refetch.
  const view = createMemo(() => JSON.stringify([p.ws.path, rev(), query()]));
  const head = createMemo(() => p.ws.git?.commit ?? "");

  let seq = 0;
  async function load(skip: number, limit: number) {
    const id = ++seq;
    setLoading(true);
    const q = new URLSearchParams({ path: p.ws.path, skip: String(skip), limit: String(limit) });
    if (rev()) q.set("rev", rev()!);
    if (query()) q.set("q", query());
    try {
      const r = await getJSON<Page>(`/api/commits?${q}`);
      if (id !== seq) return;
      const { commits, ...rest } = r;
      setPage(rest);
      // Keep the objects of unchanged commits, so their rows are not built again.
      const old = new Map(items().map((c) => [c.sha, c]));
      const fresh = commits.map((c) => {
        const o = old.get(c.sha);
        return o && JSON.stringify(o) === JSON.stringify(c) ? o : c;
      });
      setItems(skip ? [...items().slice(0, skip), ...fresh] : fresh);
    } catch (e) {
      if (id === seq) setPage({ more: false, error: (e as Error).message });
    } finally {
      if (id === seq) setLoading(false);
    }
  }

  const reload = () => void load(0, Math.min(500, Math.max(PAGE, items().length)));
  // A new view starts at the first page; a moved HEAD reloads as many as were shown.
  createEffect(
    on([view, head], ([v], prev) => {
      if (prev?.[0] === v) return reload();
      setItems([]);
      void load(0, PAGE);
    }),
  );
  const more = () => !loading() && page().more && void load(items().length, PAGE);

  // The commits the branch lacks, fetched while they are shown.
  createEffect(
    on([view, head, showBehind], ([, , shown]) => {
      if (!shown) return setBehind(null);
      const q = new URLSearchParams({ path: p.ws.path, behind: "1", limit: String(PAGE) });
      if (rev()) q.set("rev", rev()!);
      const v = view();
      getJSON<Page>(`/api/commits?${q}`).then(
        (r) => v === view() && showBehind() && setBehind(r),
        (e) => toast(`Could not list commits: ${(e as Error).message}`, true),
      );
    }),
  );
  createEffect(on(view, () => setShowBehind(false), { defer: true }));
  let pickerBtn!: HTMLButtonElement;

  const toggle = (sha: string) => {
    const s = new Set(open());
    if (s.has(sha)) s.delete(sha);
    else {
      s.add(sha);
      if (!files()[sha])
        getJSON<[string, string][]>(`/api/commits/files?path=${encodeURIComponent(p.ws.path)}&sha=${sha}`).then(
          (f) => setFiles((all) => ({ ...all, [sha]: f })),
          (e) => toast(`Could not list files: ${(e as Error).message}`, true),
        );
    }
    setOpen(s);
  };
  const show = (c: Commit, file: string | null, preview = true) => openDiff({ workspace: p.ws.name, path: p.ws.path, file, title: c.title, commit: c }, preview);
  const review = (c: Commit) =>
    pickPrompt("commit", `commit ${c.short}`, async (prompt) => {
      const q = new URLSearchParams({ prompt, sha: c.sha, short: c.short, title: c.title, author: c.author });
      try {
        const r = await getJSON<{ prompt: string }>(`/api/commits/review_prompt?${q}`);
        await askNew(p.ws.name, r.prompt);
      } catch (e) {
        toast(`Could not make the review prompt: ${(e as Error).message}`, true);
      }
    });
  const drop = (c: Commit, keep: boolean) => {
    // Unknown while searching: the list then skips commits.
    const later = query() ? null : items().slice(0, items().indexOf(c)).filter((_, i) => rows()[i]?.col === 0).length;
    const pushed = !c.unpushed && !!p.ws.git?.upstream ? " It is already pushed: the next push must force." : "";
    const s = (n: number) => (n === 1 ? "" : "s");
    const body = keep
      ? later === 0
        ? "Its changes stay, staged."
        : `${later === null ? "Every later commit is" : `The ${later} later commit${s(later)} ${later === 1 ? "is" : "are"}`} uncommitted too. All the changes stay, staged.`
      : `Its changes are thrown away. ${later === 0 ? "Uncommitted changes stay." : "The later commits are put back without it."} git reflog still has it.`;
    ask({
      title: keep ? `Uncommit ${c.short}?` : `Drop ${c.short}?`,
      body: body + pushed,
      confirm: keep ? "Uncommit" : "Drop",
      danger: !keep,
      run: () => void act({ type: "drop_commit", workspace: p.ws.name, sha: c.sha, keep }, { key: `git:${p.ws.name}` }),
    });
  };
  const toStash = (c: Commit) => {
    const later = query() ? null : items().slice(0, items().indexOf(c)).filter((_, i) => rows()[i]?.col === 0).length;
    const pushed = !c.unpushed && !!p.ws.git?.upstream ? " It is already pushed: the next push must force." : "";
    ask({
      title: `Move ${c.short} to the stash?`,
      body:
        `It leaves the branch and becomes a stash with its message and author. ${later === 0 ? "Uncommitted changes stay." : "The later commits are put back without it."} ` +
        `Pop it, or commit it again, from the stash.${pushed}`,
      confirm: "Move",
      run: () => void act({ type: "commit_to_stash", workspace: p.ws.name, sha: c.sha }, { key: `git:${p.ws.name}` }),
    });
  };
  const browse = ([kind, name]: Ref) => {
    setRev(kind === "tag" ? `refs/tags/${name}` : kind === "remote" ? `refs/remotes/${name}` : name === "HEAD" ? null : `refs/heads/${name}`);
  };
  // Drawn on from where the last page ended, while the commits above are the same objects.
  let drawn: { list: Commit[]; dimmed: boolean; rows: GraphRow[]; state: GraphState } = { list: [], dimmed: false, rows: [], state: emptyGraph() };
  const rows = createMemo(() => {
    if (query()) return [];
    const list = items();
    // Only a branch with commits of its own tones down those it shares with base.
    const dimmed = !!page().ahead;
    const n = drawn.list.length;
    const keep = dimmed === drawn.dimmed && n <= list.length && drawn.list.every((c, i) => c === list[i]);
    const from = keep ? n : 0;
    const g = graph(list.slice(from), keep ? drawn.state : emptyGraph(), (i) => dimmed && !list[from + i].own);
    drawn = { list, dimmed, rows: keep ? [...drawn.rows, ...g.rows] : g.rows, state: g.state };
    return drawn.rows;
  });
  // The branch's own first-parent line, which a search shows alone. Only its commits can be taken off the branch.
  const onLine = (c: Commit) => !!query() || rows()[items().indexOf(c)]?.col === 0;
  const cols = createMemo(() => rows().reduce((m, r) => Math.max(m, r.lanesIn, r.lanesOut, r.col + 1), 1));

  const revLabel = () => {
    const r = rev();
    if (!r) return p.ws.git?.branch ?? "HEAD";
    return r.replace(/^refs\/(heads|remotes|tags)\//, "");
  };
  const empty = () => {
    if (page().error) return page().error;
    if (query()) return "No commit matches";
    return "No commits";
  };

  return (
    <section class="shrink-0 border-t border-line p-3">
      <div class="mb-2 flex items-center gap-1 px-1">
        <SectionTitle class="flex-1">Commits</SectionTitle>
        <button
          class="grid size-6 place-items-center rounded-md text-fg-3 hover:bg-hover hover:text-fg"
          aria-label="Refresh commits"
          title="Refresh commits"
          disabled={loading()}
          onClick={() => {
            // The changes above are stale too, when you are refreshing.
            void act({ type: "refresh_git", workspace: p.ws.name }, { key: `refresh_git:${p.ws.name}`, quiet: true });
            reload();
          }}
        >
          <Show when={loading()} fallback={<Refresh size={13} />}>
            <Spinner size={12} />
          </Show>
        </button>
        <button
          class={cls("grid size-6 place-items-center rounded-md hover:bg-hover hover:text-fg", searching() ? "text-fg" : "text-fg-3")}
          aria-label="Search commits"
          title="Search commits"
          aria-pressed={searching()}
          onClick={() => {
            if (searching()) setSearch("");
            setSearching(!searching());
          }}
        >
          <Search size={13} />
        </button>
      </div>

      <button
        ref={pickerBtn}
        class="mb-1.5 flex w-full min-w-0 items-center gap-1.5 rounded-md border border-line px-2 py-1 text-left text-sm text-fg-2 hover:border-line-strong hover:text-fg"
        title="Show another branch"
        aria-haspopup="listbox"
        aria-expanded={!!picker()}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setPicker(picker() ? null : { x: r.left, y: r.bottom + 4, width: r.width });
        }}
      >
        <Branch size={13} class="shrink-0 text-fg-3" />
        <span class="min-w-0 flex-1 truncate font-mono">{revLabel()}</span>
        <Show when={rev()}>
          <span
            role="button"
            class="grid size-4 shrink-0 place-items-center rounded text-fg-3 hover:text-fg"
            title="Back to the checked-out branch"
            onClick={(e) => (e.stopPropagation(), setRev(null))}
          >
            <X size={12} />
          </span>
        </Show>
        <ChevronDown size={12} class="shrink-0 text-fg-3" />
      </button>

      <Show when={page().base && (page().ahead || page().behind)}>
        <div class="mb-1.5 flex items-center gap-2 px-1 text-xs text-fg-3">
          <span class="flex items-center gap-0.5" classList={{ "text-accent": !!page().ahead }} title={`Commits that ${page().base} lacks`}>
            <ArrowUp size={11} />
            {page().ahead}
          </span>
          <button
            class={cls("flex items-center gap-0.5 rounded px-0.5 hover:bg-hover hover:text-fg", page().behind ? "text-waiting" : "", showBehind() && "bg-hover")}
            title={showBehind() ? "Hide them" : `Show the commits on ${page().base} that this branch lacks`}
            aria-expanded={showBehind()}
            disabled={!page().behind}
            onClick={() => setShowBehind(!showBehind())}
          >
            <ArrowDown size={11} />
            {page().behind}
          </button>
          <span class="min-w-0 truncate">
            vs <span class="font-mono">{page().base}</span>
          </span>
        </div>
      </Show>

      <Show when={showBehind()}>
        <div class="mb-2 rounded-md border border-dashed border-line px-1 py-1">
          <div class="px-1 pb-0.5 text-xs text-fg-3">
            On <span class="font-mono">{page().base}</span>, not here
          </div>
          <Show when={behind()} fallback={<div class="px-1 py-1"><Spinner size={12} /></div>}>
            {(b) => (
              <>
                <For each={b().commits}>
                  {(c) => (
                    <button class="flex w-full min-w-0 flex-col rounded-md px-1 py-0.5 text-left opacity-70 hover:bg-hover hover:opacity-100" title={c.title} onClick={() => show(c, null)} onDblClick={() => show(c, null, false)}>
                      <span class="w-full truncate text-sm text-fg">{c.title}</span>
                      <span class="w-full truncate text-xs text-fg-3">
                        <span class="font-mono">{c.short}</span> · {c.author} · <Ago ts={c.created} suffix />
                      </span>
                    </button>
                  )}
                </For>
                <Show when={b().more}>
                  <div class="px-1 pt-0.5 text-xs text-fg-3">and {(page().behind ?? 0) - b().commits.length} more</div>
                </Show>
              </>
            )}
          </Show>
        </div>
      </Show>

      <Show when={searching()}>
        <input
          ref={(el) => queueMicrotask(() => el.focus())}
          value={search()}
          onInput={(e) => setSearch(e.currentTarget.value)}
          onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setSearch(""), setSearching(false))}
          placeholder="Message, author or SHA"
          aria-label="Search commits"
          class="mb-1.5 h-7 w-full rounded-md border border-line-strong bg-raised px-2 text-sm outline-none placeholder:text-fg-3 focus:border-accent/60"
        />
      </Show>

      <div class="flex flex-col">
        <For each={items()} fallback={<div class="px-2 py-3 text-sm text-fg-3">{loading() ? <Spinner size={14} /> : empty()}</div>}>
          {(c, i) => (
            <div class="flex">
              <Show when={rows()[i()]}>
                {(r) => <GraphCell row={r()} cols={cols()} merge={(c.parents?.length ?? 0) > 1} title={r().dim ? `On ${page().base}` : undefined} />}
              </Show>
              <div class="min-w-0 flex-1">
                <div
                  class={cls(
                    "group flex min-w-0 items-start gap-1 rounded-md px-1 py-1 hover:bg-hover",
                    menu()?.c.sha === c.sha && "bg-hover",
                  )}
                  onContextMenu={(e) => (e.preventDefault(), setMenu({ x: e.clientX, y: e.clientY, c }))}
                >
                  <button
                    class="mt-0.5 grid size-4 shrink-0 place-items-center text-fg-3 hover:text-fg"
                    aria-label={open().has(c.sha) ? "Hide files" : "Show files"}
                    aria-expanded={open().has(c.sha)}
                    onClick={() => toggle(c.sha)}
                  >
                    <Chevron size={12} class={cls("transition-transform", open().has(c.sha) && "rotate-90")} />
                  </button>
                  <button class="min-w-0 flex-1 text-left" title={c.message ? `${c.title}\n\n${c.message}` : c.title} onClick={() => show(c, null)} onDblClick={() => show(c, null, false)}>
                    <div class="truncate text-sm text-fg">{c.title}</div>
                    <div class="flex min-w-0 items-center gap-1 text-xs text-fg-3">
                      <span class="font-mono">{c.short}</span>
                      <Show when={c.message}>
                        <span title="Has a description">
                          <Menu size={11} />
                        </span>
                      </Show>
                      <Show when={c.unpushed}>
                        <span title="Not pushed" class="text-waiting">
                          <ArrowUp size={11} />
                        </span>
                      </Show>
                      <span class="min-w-0 truncate">
                        · {c.author} · <Ago ts={c.created} suffix />
                      </span>
                    </div>
                  </button>
                  <button
                    class="mt-0.5 grid size-5 shrink-0 place-items-center rounded text-fg-3 opacity-0 hover:bg-raised hover:text-fg focus:opacity-100 group-hover:opacity-100"
                    aria-label="Copy SHA"
                    title={`Copy ${c.sha}`}
                    onClick={() => copy(c.sha, c.short)}
                  >
                    <Copy size={12} />
                  </button>
                </div>
                <Show when={c.refs?.length}>
                  <div class="mb-0.5 ml-6 flex flex-wrap gap-1">
                    <For each={chips(c.refs as Ref[])}>
                      {({ ref: r, remotes }) => (
                        <button
                          class={cls("inline-flex max-w-full rounded px-1 font-mono text-xs leading-4 hover:brightness-110", REF_TONE[r[0]] ?? REF_TONE.local)}
                          title={r[0] === "tag" ? `Tag ${r[1]}: show its history` : `Show ${r[1]}${remotes.length ? `, also on ${remotes.join(", ")}` : ""}`}
                          onClick={() => browse(r)}
                        >
                          <span class="truncate">{r[0] === "tag" ? `# ${r[1]}` : r[1]}</span>
                          <Show when={remotes.length}>
                            <span class="shrink-0 whitespace-pre opacity-60"> · {remotes.join(" · ")}</span>
                          </Show>
                        </button>
                      )}
                    </For>
                  </div>
                </Show>
                <Show when={open().has(c.sha)}>
                  <div class="mb-1 ml-5 flex flex-col">
                    <Show when={files()[c.sha]} fallback={<div class="px-1.5 py-0.5"><Spinner size={12} /></div>}>
                      {(list) => (
                        <For each={list()} fallback={<div class="px-1.5 py-0.5 text-sm text-fg-3">No files</div>}>
                          {([code, file]) => {
                            const i = file.lastIndexOf("/");
                            return (
                              <button class="flex min-w-0 items-center gap-2 rounded-md px-1.5 py-0.5 text-left hover:bg-hover" title={file} onClick={() => show(c, file)} onDblClick={() => show(c, file, false)}>
                                <span class={cls("w-3 shrink-0 text-center font-mono text-xs font-semibold", FILE_TONE[code] ?? "text-fg-2")}>{code}</span>
                                <span class="min-w-0 truncate font-mono text-sm">
                                  <span class="text-fg">{file.slice(i + 1)}</span>
                                  <Show when={i > 0}>
                                    <span class="ml-1.5 text-fg-3">{file.slice(0, i)}</span>
                                  </Show>
                                </span>
                              </button>
                            );
                          }}
                        </For>
                      )}
                    </Show>
                  </div>
                </Show>
              </div>
            </div>
          )}
        </For>
        <Show when={items().length && page().more}>
          <div>
            <button class="flex w-full items-center justify-center gap-2 rounded-md py-1.5 text-sm text-fg-3 hover:bg-hover hover:text-fg" disabled={loading()} onClick={more}>
              {loading() ? <Spinner size={13} /> : "Load more"}
            </button>
          </div>
        </Show>
      </div>

      <Show when={picker()}>
        {(at) => <BranchPicker path={p.ws.path} at={at()} anchor={pickerBtn} current={rev()} onPick={setRev} onClose={() => setPicker(null)} />}
      </Show>
      <Show when={menu()} keyed>
        {(m) => {
          const close = () => setMenu(null);
          return (
            <Popup at={m} onClose={close} class="min-w-[12rem]">
              <div role="menu">
                <MenuItem icon={<FileDiff size={14} />} label="Show changes" run={() => show(m.c, null)} close={close} />
                <Show when={hasAgent()}>
                  <MenuItem icon={<Juggle size={14} />} label={`Review with ${agentLabel()}`} run={() => void review(m.c)} close={close} />
                </Show>
                <MenuItem icon={<Copy size={14} />} label="Copy SHA" run={() => copy(m.c.sha, "SHA")} close={close} />
                <MenuItem label="Copy short SHA" run={() => copy(m.c.short, "short SHA")} close={close} />
                <MenuItem label="Copy message" run={() => copy(m.c.message ? `${m.c.title}\n\n${m.c.message}` : m.c.title, "message")} close={close} />
                <Show when={!rev() && onLine(m.c)}>
                  <div class="my-1 h-px bg-line" />
                  <Show when={m.c.sha === head()}>
                    <MenuItem icon={<Rename size={14} />} label="Amend commit…" run={() => setAmendFor(p.ws.name)} close={close} />
                  </Show>
                  <MenuItem icon={<Undo size={14} />} label="Uncommit, keep changes" run={() => drop(m.c, true)} close={close} />
                  <Show when={(m.c.parents?.length ?? 1) === 1}>
                    <MenuItem icon={<Archive size={14} />} label="Move to stash" run={() => toStash(m.c)} close={close} />
                  </Show>
                  <MenuItem icon={<Trash size={14} />} label="Drop commit" run={() => drop(m.c, false)} close={close} />
                </Show>
              </div>
            </Popup>
          );
        }}
      </Show>
    </section>
  );
}
