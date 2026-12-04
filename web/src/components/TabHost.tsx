import { For, Index, Show, batch, createEffect, createMemo, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { Dynamic } from "solid-js/web";
import type { Win } from "../api";
import { backTo, closeDiff, diffId, diffLabel, diffTabs, goTab, isDiff, modalOpen, openDiff, pinDiff, placeDiffs, toast, type DiffTarget } from "../store";
import { cls, layoutChar } from "../util";
import { Columns, Grip, Maximize, Minimize, PopOut, Undo, X, diffIcon } from "./icons";
import { MenuButton, type MenuItem } from "./ui";
import { groupOf, pruneGroups, setPaneCommands, splitWith, unsplit, updateGroup, type SplitGroup } from "../layout";
import { MAX_PANES, edgeAt, layout, leaves, move, neighbor, nodeAt, rotate, setSizes, type Divider, type Edge as Side, type Node, type Rect, type Way } from "../splits";

const pct = (f: number) => `${f * 100}%`;
const box = (r: Rect) => ({ left: pct(r.x), top: pct(r.y), width: pct(r.w), height: pct(r.h) });
const half = (r: Rect, e: Side): Rect =>
  e === "left" ? { ...r, w: r.w / 2 } : e === "right" ? { ...r, x: r.x + r.w / 2, w: r.w / 2 } : e === "top" ? { ...r, h: r.h / 2 } : { ...r, y: r.y + r.h / 2, h: r.h / 2 };
const sameIds = (a: string[], b: string[]) => a.join() === b.join();

function wideScreen() {
  const m = matchMedia("(min-width: 768px)");
  const [wide, setWide] = createSignal(m.matches);
  const on = () => setWide(m.matches);
  m.addEventListener("change", on);
  onCleanup(() => m.removeEventListener("change", on));
  return wide;
}

export function nextPane(tree: Node, id: string, open: (id: string) => boolean): string | undefined {
  const ways: Way[] = ["right", "left", "down", "up"];
  return ways.map((way) => neighbor(tree, id, way)).find((x): x is string => !!x && open(x)) ?? leaves(tree).find((x) => x !== id && open(x));
}

/** The tmux windows a host shows as tabs, next to its diff tabs. */
export interface HostWindows {
  list: () => Win[];
  title: (w: Win) => string;
  tip: (w: Win) => string;
  icon: (w: Win, size: number, active: boolean) => JSX.Element;
  pane: (w: Win, focus: boolean) => JSX.Element;
  move: (id: string, before: string | null) => Promise<unknown>;
  close: (w: Win, next?: string) => void;
  closeMany: (wins: Win[]) => void;
}

const outerDrags = new Map<string, (e: PointerEvent, d: DiffTarget) => void>();
/** Drag a view from outside into a host's tabs: onto the tab row for its own tab, or onto a pane's edge for a split. */
export function dragToTabs(host: string, e: PointerEvent, d: DiffTarget) {
  outerDrags.get(host)?.(e, d);
}

/** A row of tabs over panes that can split: a workspace's windows and diffs, or the GitLab view's tabs. */
export function TabHost(p: {
  host: string;
  selected: string | null;
  windows?: HostWindows;
  view: (d: DiffTarget, close: () => void) => JSX.Element;
  /** More things to open in a split, before the open tabs. */
  splitNew?: (target: () => string, edge: (e?: MouseEvent) => Side) => MenuItem[];
  rowEnd?: JSX.Element;
  hideRow?: () => boolean;
  /** Shown when no tab is. */
  empty: () => JSX.Element;
  onEscape?: () => void;
  side?: JSX.Element;
}) {
  const wins = () => p.windows?.list() ?? [];
  const goto = (id: string | null, replace = false) => goTab(p.host, id, replace);
  const diffs = () => diffTabs()[p.host] ?? [];
  const diffOf = (id: string | null | undefined) => diffs().find((d) => diffId(d) === id);
  const winOf = (id: string | null | undefined) => wins().find((w) => w.id === id);
  const current = createMemo(() => winOf(p.selected) ?? null);
  const diff = createMemo(() => diffOf(p.selected));
  const groupFor = (id: string | null | undefined) => (id ? groupOf(p.host, id) : undefined);
  /** A diff tab of its own. One in a split shows in its pane instead. */
  const lone = createMemo(() => (diff() && !groupFor(p.selected) ? diff() : undefined));
  const onDiff = () => !!lone();
  // A lone diff tab hides the window shown before it, so a terminal stays connected and keeps its screen.
  const shownId = createMemo<string | null>((prev) => current()?.id ?? (diff() && !onDiff() ? p.selected : onDiff() ? prev : null), null);
  const shown = createMemo(() => winOf(shownId()) ?? null);
  const titleOf = (id: string) => ((w) => (w ? p.windows!.title(w) : ((d) => (d ? diffLabel(d) : ""))(diffOf(id))))(winOf(id));
  const iconOf = (id: string, size: number, active: boolean) => {
    const w = winOf(id);
    if (w) return p.windows!.icon(w, size, active);
    const d = diffOf(id);
    return d ? <Dynamic component={diffIcon(d)} size={size} class={cls("shrink-0", active ? "text-accent" : "text-fg-3")} /> : null;
  };
  const wide = wideScreen();

  // Windows keep the order tmux gives them; a diff tab follows the tab it was put after.
  const flatIds = createMemo(
    () => {
      const ws = wins().map((w) => w.id);
      const ds = diffs();
      const open = new Set([...ws, ...ds.map(diffId)]);
      const anchor = (d: DiffTarget) => (d.after === null ? null : d.after && open.has(d.after) ? d.after : undefined);
      const out: string[] = [];
      const done = new Set<string>();
      const follow = (id: string | null) => {
        for (const d of ds) {
          const k = diffId(d);
          if (done.has(k) || anchor(d) !== id) continue;
          done.add(k);
          out.push(k);
          follow(k);
        }
      };
      const add = (id: string) => {
        if (done.has(id)) return;
        done.add(id);
        out.push(id);
        follow(id);
      };
      follow(null);
      ws.forEach(add);
      ds.forEach((d) => add(diffId(d)));
      return out;
    },
    [],
    { equals: sameIds },
  );
  // A split tab sits in the tab row where its first member would be.
  const tabIds = createMemo(
    () => {
      const done = new Set<SplitGroup>();
      const out: string[] = [];
      for (const id of flatIds()) {
        const g = groupFor(id);
        if (!g) out.push(id);
        else if (!done.has(g)) (done.add(g), out.push(id));
      }
      return out;
    },
    [],
    { equals: sameIds },
  );
  /** The windows and diffs of the tab that starts with rep, in tab order. */
  const tabMembers = (rep: string) => {
    const g = groupFor(rep);
    return g ? flatIds().filter((id) => leaves(g.tree).includes(id)) : [rep];
  };
  const tabWins = (rep: string) => tabMembers(rep).flatMap((id) => winOf(id) ?? []);
  const repOf = (id: string) => {
    const g = groupFor(id);
    return g ? (flatIds().find((x) => leaves(g.tree).includes(x)) ?? id) : id;
  };
  const goRep = (rep: string) => goto(groupFor(rep)?.focus ?? rep);
  /** Move a tab, all it holds, before another tab, or last. Diff tabs take their new places at once; windows move in tmux. */
  const moveTab = async (rep: string, before: string | null) => {
    const reps = tabIds().filter((r) => r !== rep);
    const at = before ? reps.indexOf(before) : -1;
    reps.splice(at < 0 ? reps.length : at, 0, rep);
    const flat = reps.flatMap(tabMembers);
    placeDiffs(p.host, Object.fromEntries(flat.flatMap((id, i) => (isDiff(id) ? [[id, i ? flat[i - 1] : null]] : []))));
    const mine = tabMembers(rep);
    const next = flat.slice(flat.indexOf(mine[mine.length - 1]) + 1).find((id) => !isDiff(id)) ?? null;
    for (const w of tabWins(rep)) await p.windows?.move(w.id, next);
  };
  /** Put id on an edge of target. A preview diff gets pinned, so the next preview does not replace it in the split. */
  const joinSplit = (target: string, id: string, edge: Side) => {
    for (const x of [target, id]) if (isDiff(x)) pinDiff(p.host, x);
    return splitWith(p.host, target, id, edge);
  };
  createEffect(() => pruneGroups(p.host, new Set([...wins().map((x) => x.id), ...diffs().map(diffId)])));

  let tabs: HTMLDivElement | undefined;
  let nav: HTMLElement | undefined;
  let area: HTMLDivElement | undefined;
  let loneEl: HTMLDivElement | undefined;
  let mainEl: HTMLElement | undefined;
  // A plain mouse wheel only scrolls vertically; the tab row only scrolls sideways.
  const wheelTabs = (e: WheelEvent) => {
    if (!tabs || e.deltaX || tabs.scrollWidth <= tabs.clientWidth) return;
    e.preventDefault();
    tabs.scrollLeft += e.deltaY;
  };
  createEffect(() => {
    p.selected;
    tabIds().length;
    requestAnimationFrame(() =>
      tabs?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" }),
    );
  });

  // Drag a tab to move its window. A mouse drags once it moves a little.
  // A finger must hold the tab still first, because a finger that moves scrolls the tab row.
  // The tab follows the pointer and the others slide aside; positions are measured once, at the start.
  type Drag = { id: string; from: number; ids: string[]; lefts: number[]; widths: number[]; gap: number; x: number; scroll: number; slot?: number };
  const [drag, setDrag] = createSignal<Drag | null>(null);
  /** A tab or a pane on its way to a split: drop on a pane's edge to put it there, or on the tab row to give it its own tab. */
  /** A view dragged in from outside with nothing open can drop anywhere: "all". */
  type Drop = { target: string; edge: Side } | { before: string | null; at: number } | { all: true } | null;
  const [carry, setCarry] = createSignal<{ id: string; label?: string; x: number; y: number; drop: Drop } | null>(null);
  const [dx, setDx] = createSignal(0);
  const [settling, setSettling] = createSignal(false);
  let press: { id: string; x: number; pointer: number; touch: boolean; timer?: number } | null = null;
  let dragged = false;
  // Pointer moves only store the position; one frame loop scrolls the row and moves the tab.
  let pointerX = 0;
  let pointerY = 0;
  let frame = 0;
  /** The tab under a dragged tab, and since when: held there, it opens, so you can drop on its content. */
  let hover = { k: -1, at: 0, done: false };

  /** Where the dragged tab lands, as an index among the other tabs. */
  const slot = createMemo(() => {
    const d = drag();
    if (!d) return -1;
    if (d.slot !== undefined) return d.slot;
    // A neighbour gives way once the dragged tab's leading edge passes its middle.
    const left = d.lefts[d.from] + dx();
    const right = left + d.widths[d.from];
    let t = d.from;
    d.ids.forEach((_, k) => {
      const mid = d.lefts[k] + d.widths[k] / 2;
      if (k < d.from && left < mid) t--;
      if (k > d.from && right > mid) t++;
    });
    return t;
  });
  const shiftOf = (id: string) => {
    const d = drag();
    if (!d || carry()) return 0;
    const k = d.ids.indexOf(id);
    if (k === d.from) return dx();
    const t = slot();
    const s = d.widths[d.from] + d.gap;
    if (k > d.from && k <= t) return -s;
    if (k < d.from && k >= t) return s;
    return 0;
  };

  const unlisten = () => {
    window.removeEventListener("pointermove", onDragMove);
    window.removeEventListener("pointerup", onDragUp);
    window.removeEventListener("pointercancel", onDragCancel);
    window.removeEventListener("touchmove", stopScroll);
    window.removeEventListener("keydown", onDragKey, true);
  };
  const endPress = () => {
    if (press?.timer) clearTimeout(press.timer);
    press = null;
    cancelAnimationFrame(frame);
    unlisten();
    setDrag(null);
    setCarry(null);
    setSettling(false);
    setDx(0);
    // The click that follows the drop must not select the tab.
    setTimeout(() => (dragged = false));
  };
  const begin = () => {
    if (!press || !tabs) return;
    const row = tabs.getBoundingClientRect();
    const els = [...tabs.querySelectorAll<HTMLElement>("[data-win]")];
    const rects = els.map((el) => el.getBoundingClientRect());
    const lefts = rects.map((r) => r.left - row.left + tabs!.scrollLeft);
    const widths = rects.map((r) => r.width);
    const ids = els.map((el) => el.dataset.win!);
    const from = ids.indexOf(press.id);
    if (from < 0) return;
    dragged = true;
    const gap = ids.length > 1 ? lefts[1] - lefts[0] - widths[0] : 0;
    setDx(0);
    setDrag({ id: press.id, from, ids, lefts, widths, gap, x: press.x, scroll: tabs.scrollLeft });
    pointerX = press.x;
    hover = { k: -1, at: 0, done: false };
    frame = requestAnimationFrame(tick);
  };
  const EDGE = 48;
  const tick = () => {
    const d = drag();
    if (!d || settling() || !tabs) return;
    const r = tabs.getBoundingClientRect();
    // Pulled down out of the row, a lone window's tab drops into a split instead.
    if (nav && pointerY > nav.getBoundingClientRect().bottom + 6 && !groupFor(d.id)) {
      setDx(0);
      setCarry({ id: d.id, x: pointerX, y: pointerY, drop: paneDrop(pointerX, pointerY, d.id) });
    } else {
      setCarry(null);
      // Faster the closer the pointer is to the edge, up to 16px a frame.
      const into = (gap: number) => 16 * Math.min(1, Math.max(0, (EDGE - gap) / EDGE));
      tabs.scrollLeft += into(r.right - pointerX) - into(pointerX - r.left);
      follow(pointerX);
      const x = pointerX - r.left + tabs.scrollLeft;
      const k = pointerY >= r.top && pointerY < r.bottom ? d.ids.findIndex((_, k) => k !== d.from && d.lefts[k] <= x && x < d.lefts[k] + d.widths[k]) : -1;
      if (k !== hover.k) hover = { k, at: performance.now(), done: false };
      else if (k >= 0 && !hover.done && performance.now() - hover.at > 400) {
        hover.done = true;
        goRep(d.ids[k]);
      }
    }
    frame = requestAnimationFrame(tick);
  };
  const follow = (x: number) => {
    const d = drag()!;
    const end = d.lefts[d.lefts.length - 1] + d.widths[d.widths.length - 1];
    const raw = x - d.x + tabs!.scrollLeft - d.scroll;
    setDx(Math.min(Math.max(raw, -d.lefts[d.from]), end - d.widths[d.from] - d.lefts[d.from]));
  };
  /** Slide the tab into its place, then move the window there. */
  const drop = (keep: boolean) => {
    const d = drag();
    if (!d || settling()) return endPress();
    cancelAnimationFrame(frame);
    unlisten();
    const t = keep ? slot() : d.from;
    const left = t > d.from ? d.lefts[t] + d.widths[t] - d.widths[d.from] : t < d.from ? d.lefts[t] : d.lefts[d.from];
    const before = d.ids.filter((id) => id !== d.id)[t] ?? null;
    batch(() => {
      setDrag({ ...d, slot: t });
      setSettling(true);
      setDx(left - d.lefts[d.from]);
    });
    setTimeout(() => {
      if (drag()?.id !== d.id) return;
      batch(() => {
        if (t !== d.from) void moveTab(d.id, before);
        endPress();
      });
    }, 160);
  };
  const onDragMove = (e: PointerEvent) => {
    if (!press || e.pointerId !== press.pointer || settling()) return;
    pointerX = e.clientX;
    pointerY = e.clientY;
    if (!drag()) {
      const moved = Math.abs(e.clientX - press.x);
      if (press.touch && moved > 8) endPress();
      else if (!press.touch && moved > 5) begin();
    }
  };
  const onDragUp = (e: PointerEvent) => {
    if (!press || e.pointerId !== press.pointer) return;
    const c = carry();
    if (c && drag()) {
      const at = c.drop;
      if (at && "target" in at && joinSplit(at.target, c.id, at.edge)) goto(c.id);
      endPress();
    } else if (drag()) drop(true);
    else endPress();
  };
  const onDragCancel = () => (drag() ? drop(false) : endPress());
  const stopScroll = (e: TouchEvent) => drag() && e.preventDefault();
  const onDragKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !drag()) return;
    e.preventDefault();
    e.stopPropagation();
    drop(false);
  };
  const onTabDown = (e: PointerEvent, id: string) => {
    if (e.button !== 0 || (e.target as Element).closest("button") || settling()) return;
    endPress();
    const touch = e.pointerType === "touch";
    press = { id, x: e.clientX, pointer: e.pointerId, touch };
    if (touch) press.timer = window.setTimeout(begin, 400);
    window.addEventListener("pointermove", onDragMove);
    window.addEventListener("pointerup", onDragUp);
    window.addEventListener("pointercancel", onDragCancel);
    window.addEventListener("touchmove", stopScroll, { passive: false });
    window.addEventListener("keydown", onDragKey, true);
  };
  onCleanup(endPress);

  const shownGroup = () => groupFor(shownId());
  const tree = createMemo<Node | null>(() => {
    const id = shownId();
    return id ? (shownGroup()?.tree ?? { leaf: id }) : null;
  });
  const paneIds = createMemo(() => (tree() ? leaves(tree()!) : []), [], { equals: sameIds });
  // A phone has room for one pane: the focused one.
  const solo = () => {
    const g = shownGroup();
    return g?.max ?? (g && !wide() ? shownId() : null);
  };
  const view = createMemo(() => {
    const t = tree();
    if (!t) return { panes: [], dividers: [] };
    const one = solo();
    return layout(one ? { leaf: one } : t);
  });
  const paneEl = (id: string) => area?.querySelector<HTMLElement>(`[data-pane="${CSS.escape(id)}"]`);
  const focusPane = (id: string) => id !== p.selected && goto(id, true);
  /** From the keyboard: a chat pane takes the keys from the terminal that had them. A terminal focuses itself. */
  const focusPaneKey = (id: string) => {
    focusPane(id);
    requestAnimationFrame(() => {
      const el = paneEl(id);
      if (el && !el.contains(document.activeElement)) el.focus();
    });
  };
  createEffect(() => {
    const id = shownId();
    const g = shownGroup();
    if (!id || !g || onDiff()) return;
    if (g.focus !== id || (g.max && g.max !== id)) updateGroup(p.host, id, (x) => ({ ...x, focus: id, max: x.max === id ? id : undefined }));
  });
  const toggleMax = (id: string) => updateGroup(p.host, id, (g) => ({ ...g, focus: id, max: g.max ? undefined : id }));

  const [resizing, setResizing] = createSignal(false);
  /** Drag a line between panes. Each pane keeps at least 80px. */
  const startResize = (e: PointerEvent, d: Divider) => {
    const id = shownId();
    const g = shownGroup();
    const node = g && nodeAt(g.tree, d.path);
    if (e.button !== 0 || !id || !area || !node || "leaf" in node) return;
    e.preventDefault();
    const rect = area.getBoundingClientRect();
    const row = d.dir === "row";
    const span = row ? d.group.w * rect.width : d.group.h * rect.height;
    const start = row ? e.clientX : e.clientY;
    const sizes = [...node.sizes];
    const pair = sizes[d.index] + sizes[d.index + 1];
    const min = Math.min(pair / 2, 80 / span);
    const onMove = (ev: PointerEvent) => {
      const a = Math.min(pair - min, Math.max(min, sizes[d.index] + ((row ? ev.clientX : ev.clientY) - start) / span));
      const next = [...sizes];
      next[d.index] = a;
      next[d.index + 1] = pair - a;
      updateGroup(p.host, id, (x) => ({ ...x, tree: setSizes(x.tree, d.path, next) }));
    };
    const up = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", up);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      setResizing(false);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", up);
    document.body.style.cursor = row ? "col-resize" : "row-resize";
    document.body.style.userSelect = "none";
    setResizing(true);
  };
  const evenSizes = (d: Divider) => {
    const id = shownId();
    const node = id && tree() && nodeAt(tree()!, d.path);
    if (id && node && !("leaf" in node)) updateGroup(p.host, id, (x) => ({ ...x, tree: setSizes(x.tree, d.path, node.children.map(() => 1)) }));
  };

  const inside = (r: DOMRect, x: number, y: number) => x >= r.left && x < r.right && y >= r.top && y < r.bottom;
  /** The panes on screen: a lone diff tab is one pane that fills its area. */
  const dropPanes = () => (onDiff() ? [{ id: p.selected!, x: 0, y: 0, w: 1, h: 1 }] : view().panes);
  /** The pane edge under the pointer, for the window or diff id. Not its own pane, and not a full split it is not in. */
  const paneDrop = (x: number, y: number, id: string): Drop => {
    const rect = (onDiff() ? loneEl : area)?.getBoundingClientRect();
    if (!rect?.width || !inside(rect, x, y)) return null;
    const fx = (x - rect.left) / rect.width;
    const fy = (y - rect.top) / rect.height;
    const pane = dropPanes().find((r) => fx >= r.x && fx < r.x + r.w && fy >= r.y && fy < r.y + r.h);
    if (!pane || pane.id === id || !(winOf(pane.id) || diffOf(pane.id))) return null;
    if (!paneIds().includes(id) && paneIds().length >= MAX_PANES) return null;
    return { target: pane.id, edge: edgeAt((fx - pane.x) / pane.w, (fy - pane.y) / pane.h) };
  };
  const rowDrop = (x: number, y: number): Drop => {
    if (!nav || !tabs || !inside(nav.getBoundingClientRect(), x, y)) return null;
    const els = [...tabs.querySelectorAll<HTMLElement>("[data-win]")];
    const next = els.find((el) => {
      const r = el.getBoundingClientRect();
      return r.left + r.width / 2 > x;
    });
    const edge = next ? next.getBoundingClientRect().left - 3 : (els.at(-1)?.getBoundingClientRect().right ?? 0) + 3;
    return { before: next?.dataset.win ?? null, at: edge - nav.getBoundingClientRect().left };
  };
  const zone = () => {
    const at = carry()?.drop;
    if (!at || !("target" in at)) return null;
    const r = dropPanes().find((x) => x.id === at.target);
    return r ? half(r, at.edge) : null;
  };
  /** Drag with the pointer from e; drop gives where it would land, done takes it there. */
  const carryFrom = (e: PointerEvent, id: string, label: string | undefined, dropAt: (x: number, y: number) => Drop, done: (at: Drop) => void) => {
    const x0 = e.clientX;
    const y0 = e.clientY;
    let on = false;
    const onMove = (ev: PointerEvent) => {
      if (!on && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
      if (!on) document.body.style.userSelect = "none";
      on = true;
      setCarry({ id, label, x: ev.clientX, y: ev.clientY, drop: dropAt(ev.clientX, ev.clientY) });
    };
    const stop = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("keydown", key, true);
      document.body.style.userSelect = "";
      setCarry(null);
    };
    const up = () => {
      const at = carry()?.drop ?? null;
      stop();
      if (!on) return;
      // The click that ends a drag must not also click what was dragged.
      const swallow = (ev: MouseEvent) => (ev.stopPropagation(), ev.preventDefault());
      window.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallow, true));
      if (at) done(at);
    };
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopPropagation();
      on = false;
      stop();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", up);
    window.addEventListener("keydown", key, true);
  };
  /** Drag a pane by its header: onto another pane's edge, or onto the tab row. */
  const startPaneDrag = (e: PointerEvent, id: string) => {
    if (e.button !== 0 || (e.target as Element).closest("button")) return;
    e.preventDefault();
    carryFrom(e, id, undefined, (x, y) => paneDrop(x, y, id) ?? rowDrop(x, y), (at) => {
      if (!at || "all" in at) return;
      if ("target" in at) updateGroup(p.host, id, (g) => ({ ...g, tree: move(g.tree, id, at.target, at.edge), focus: id }));
      else {
        unsplit(p.host, id);
        void moveTab(id, at.before);
      }
      focusPane(id);
    });
  };
  /** A view from outside: it opens as a tab where it is dropped. */
  const startOuterDrag = (e: PointerEvent, d: DiffTarget) => {
    // A finger that moves scrolls what it is on.
    if (e.button !== 0 || e.pointerType === "touch") return;
    const id = diffId(d);
    const anywhere = (x: number, y: number): Drop => {
      const r = mainEl?.getBoundingClientRect();
      return r && inside(r, x, y) && !paneIds().length ? { all: true } : null;
    };
    carryFrom(e, id, d.title, (x, y) => paneDrop(x, y, id) ?? rowDrop(x, y) ?? anywhere(x, y), (at) => {
      if (!at) return;
      openDiff({ ...d, workspace: p.host, preview: undefined }, false, false);
      if ("target" in at) joinSplit(at.target, id, at.edge);
      else if ("before" in at) {
        unsplit(p.host, id);
        void moveTab(id, at.before);
      }
      goto(id);
    });
  };
  // The host is read once per run: read during cleanup, it can come from a route the page has
  // left, and Solid then throws a stale read that stops every later update.
  createEffect(() => {
    const host = p.host;
    outerDrags.set(host, startOuterDrag);
    onCleanup(() => outerDrags.get(host) === startOuterDrag && outerDrags.delete(host));
  });

  const splitMenus = new Map<string, (below: boolean) => void>();
  createEffect(() => {
    const g = shownGroup();
    const id = shownId();
    if (!id || onDiff()) return setPaneCommands(null);
    const openMenu = (below: boolean) => () => {
      const menu = splitMenus.get(repOf(id));
      if (menu) menu(below);
      else toast(`A tab holds at most ${MAX_PANES} panes.`, true);
    };
    const opens = {
      s: { label: "Open in a split to the right", keys: "s", run: openMenu(false) },
      S: { label: "Open in a split below", keys: "S", run: openMenu(true) },
    };
    if (!g) return setPaneCommands(opens);
    const to = (way: Way) => () => {
      const n = neighbor(g.tree, id, way);
      if (n) focusPaneKey(n);
    };
    const left = { label: "Pane to the left", keys: "h", run: to("left") };
    const down = { label: "Pane below", keys: "j", run: to("down") };
    const up = { label: "Pane above", keys: "k", run: to("up") };
    const right = { label: "Pane to the right", keys: "l", run: to("right") };
    setPaneCommands({
      ...opens,
      h: left,
      j: down,
      k: up,
      l: right,
      ArrowLeft: left,
      ArrowDown: down,
      ArrowUp: up,
      ArrowRight: right,
      r: { label: "Rotate the split", keys: "r", run: () => updateGroup(p.host, id, (x) => ({ ...x, tree: rotate(x.tree, id) })) },
      "!": { label: "Move the pane to its own tab", keys: "!", run: () => unsplit(p.host, id) },
      M: { label: g.max ? "Restore the pane" : "Maximize the pane", keys: "M", run: () => toggleMax(id) },
    });
  });
  onCleanup(() => setPaneCommands(null));

  const splitItems = (rep: string, below: () => boolean): MenuItem[] => {
    const target = () => groupFor(rep)?.focus ?? rep;
    const edge = (e?: MouseEvent): Side => (e?.shiftKey || below() ? "bottom" : "right");
    const others = tabIds().filter((id) => id !== rep && !groupFor(id));
    return [
      ...(p.splitNew?.(target, edge) ?? []),
      ...others.map((id, i) => ({
        section: i ? undefined : "Open tabs",
        label: titleOf(id),
        icon: iconOf(id, 14, false),
        run: (e?: MouseEvent) => joinSplit(target(), id, edge(e)) && goto(id),
      })),
    ];
  };

  /** A pane that closes passes the focus to a pane next to it. */
  const closeWindow = (win: Win) => {
    const g = groupFor(win.id);
    const next = g && win.id === p.selected ? nextPane(g.tree, win.id, () => true) : undefined;
    p.windows?.close(win, next);
  };
  /** A diff pane that closes passes the focus on too. */
  const closeDiffTab = (id: string) => {
    const g = groupFor(id);
    const next = g && id === p.selected ? nextPane(g.tree, id, (x) => !!(winOf(x) || diffOf(x))) : undefined;
    closeDiff(p.host, id);
    if (next) goto(next, true);
  };
  const closeTab = (rep: string) => {
    const ws = tabWins(rep);
    const ds = tabMembers(rep).filter(isDiff);
    if (!ws.length) return ds.forEach(closeDiffTab);
    ds.forEach((id) => closeDiff(p.host, id));
    if (ws.length === 1) closeWindow(ws[0]);
    else p.windows?.closeMany(ws);
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || modalOpen() || e.metaKey) return;
    const char = layoutChar(e);
    if (e.ctrlKey && !char) return;
    if ((e.target as HTMLElement).closest("input,textarea,[contenteditable],.xterm")) return;
    const ids = tabIds();
    const i = p.selected ? ids.indexOf(repOf(p.selected)) : -1;
    const alt = e.altKey && !char;
    const k = alt ? e.code.replace(/^Digit/, "") : e.key;
    if (alt && e.shiftKey && (k === "ArrowLeft" || k === "ArrowRight")) {
      const j = k === "ArrowLeft" ? i - 1 : i + 1;
      if (i >= 0 && j >= 0 && j < ids.length) void moveTab(ids[i], k === "ArrowLeft" ? ids[j] : (ids[j + 1] ?? null));
    } else if (alt && /^[1-9]$/.test(k)) {
      const rep = ids[+k - 1];
      if (rep) goRep(rep);
    } else if (alt) return;
    else if (k === "]" && ids.length) goRep(ids[(i + 1) % ids.length]);
    else if (k === "[" && ids.length) goRep(ids[((i < 0 ? ids.length : i) - 1 + ids.length) % ids.length]);
    else return;
    e.preventDefault();
  };
  onMount(() => window.addEventListener("keydown", onKey));
  onCleanup(() => window.removeEventListener("keydown", onKey));

  const content = (d: DiffTarget) => p.view(d, () => closeDiffTab(diffId(d)));
  const dropZone = () => (
    <Show when={carry()}>
      <div class="absolute inset-0 z-20">
        <Show when={zone()}>{(z) => <div class="absolute rounded-md border-2 border-accent bg-accent/15 transition-all duration-100" style={box(z())} />}</Show>
      </div>
    </Show>
  );

  return (
    <div class="flex min-h-0 flex-1 flex-col">
      <nav ref={nav} class={cls("relative flex items-center gap-1.5 border-b border-line bg-panel/60 px-2 py-0.5 sm:px-3", p.hideRow?.() && "md:hidden", !tabIds().length && !carry() && !p.rowEnd && "hidden")}>
        <Show when={((d) => d && "at" in d && d)(carry()?.drop)}>
          {(d) => <span class="pointer-events-none absolute inset-y-1.5 z-20 w-0.5 rounded-full bg-accent" style={{ left: `${d().at}px` }} />}
        </Show>
        <div
          ref={tabs}
          class="flex min-h-8 min-w-0 items-center gap-1.5 overflow-x-auto overflow-y-hidden py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          // Like Chrome: tabs share one width, which only shrinks when the row is full.
          style={{ flex: `0 1 calc(${tabIds().length} * 13.375rem - 0.375rem)` }}
          role="tablist"
          onWheel={wheelTabs}
        >
          <For each={tabIds()}>
            {(rep, i) => {
              const members = () => tabMembers(rep);
              const split = () => members().length > 1;
              // The tab shows its focused member; a lone tab is that member.
              const top = () => ((f) => (f && members().includes(f) ? f : members()[0]))(groupFor(rep)?.focus);
              const win = () => winOf(top());
              const d = () => (split() ? undefined : diffOf(rep));
              const active = () => members().includes(p.selected ?? "");
              const lifted = () => drag()?.id === rep;
              let below = false;
              return (
                <Show when={win() || diffOf(top())}>
                  <div
                    role="tab"
                    aria-selected={active()}
                    data-win={rep}
                    class={cls(
                      "group relative flex h-8 min-w-28 max-w-52 flex-[1_1_0%] cursor-pointer select-none items-center gap-2 rounded-lg border pl-2.5 pr-1.5 text-base",
                      d() && p.windows && "border-dashed",
                      active() || lifted()
                        ? cls("border-line-strong bg-raised text-fg", lifted() ? cls("z-10 cursor-grabbing shadow-lg", carry() && "opacity-50") : "shadow-soft")
                        : "border-line bg-raised/40 text-fg-2 hover:border-line-strong hover:bg-raised/80 hover:text-fg",
                      !drag() ? "transition-colors" : cls("will-change-transform", !lifted() && "transition-transform duration-150 ease-out"),
                      lifted() && settling() && "transition-transform duration-150 ease-out",
                    )}
                    style={{ transform: drag() ? `translateX(${shiftOf(rep)}px)` : undefined }}
                    onPointerDown={(e) => onTabDown(e, rep)}
                    onContextMenu={(e) => drag() && e.preventDefault()}
                    onClick={() => dragged || goRep(rep)}
                    onDblClick={() => d() && pinDiff(p.host, rep)}
                    onAuxClick={(e) => e.button === 1 && closeTab(rep)}
                    title={`${split() ? members().map(titleOf).join(" · ") : win() ? p.windows!.tip(win()!) : ((x) => (x?.commit ? `${x.commit.short} ${x.commit.title}` : x?.title))(d())} · Alt+${i() + 1}`}
                  >
                    <Show when={split()} fallback={iconOf(rep, 14, active())}>
                      <span class="flex shrink-0 items-center gap-0.5">
                        <For each={members()}>{(x) => iconOf(x, 12, active() && x === top())}</For>
                      </span>
                    </Show>
                    <span class={cls("min-w-0 flex-1 truncate", d()?.preview && "italic")}>{titleOf(top())}</span>
                    <Show when={!split() && win() && diffs().find((x) => diffId(x) === backTo(p.host, rep))}>
                      {(back) => (
                        <button
                          class="flex h-5 min-w-0 max-w-[6rem] items-center gap-1 rounded bg-hover px-1.5 text-xs text-fg-3 hover:bg-accent/15 hover:text-accent"
                          title={`Opened from ${diffLabel(back())}: go back to it. Closing this window goes back too.`}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            goto(diffId(back()));
                          }}
                        >
                          <Undo size={11} class="shrink-0" />
                          <span class="truncate">{diffLabel(back())}</span>
                        </button>
                      )}
                    </Show>
                    <Show when={members().length < MAX_PANES && splitItems(rep, () => false).length}>
                      <span class="hidden shrink-0 md:group-hover:block has-[[aria-expanded=true]]:block" onClick={(e) => e.stopPropagation()}>
                        <MenuButton
                          label="Split: open next to it. Shift-click: below it"
                          icon={<Columns size={12} />}
                          size="sm"
                          class="size-5! rounded! text-fg-3"
                          onOpen={(e) => (below = e.shiftKey)}
                          control={(open) => {
                            const menu = (b: boolean) => open(new MouseEvent("click", { shiftKey: b }));
                            splitMenus.set(rep, menu);
                            onCleanup(() => splitMenus.get(rep) === menu && splitMenus.delete(rep));
                          }}
                          items={splitItems(rep, () => below)}
                        />
                      </span>
                    </Show>
                    <button
                      class={cls(
                        "grid size-5 shrink-0 place-items-center rounded text-fg-3 hover:bg-hover hover:text-fg group-hover:opacity-100",
                        active() ? "opacity-60" : "opacity-0",
                      )}
                      onClick={(e) => {
                        e.stopPropagation();
                        closeTab(rep);
                      }}
                      aria-label={split() ? "Close the tab" : d() && p.windows ? "Close diff" : win() ? "Close window" : "Close the tab"}
                    >
                      <X size={12} />
                    </button>
                    <Show when={active()}>
                      <span class="absolute inset-x-3 -bottom-px h-[2px] rounded-full bg-accent" />
                    </Show>
                  </div>
                </Show>
              );
            }}
          </For>
        </div>
        {p.rowEnd}
      </nav>

      <div class="flex min-h-0 flex-1">
        <main ref={mainEl} class="relative flex min-w-0 flex-1 flex-col">
          <Show when={lone()} keyed>
            {(d) => (
              <div
                ref={loneEl}
                class="relative min-h-0 flex-1"
                onKeyDown={(e) => {
                  if (!p.onEscape || e.key !== "Escape" || e.defaultPrevented || (e.target as HTMLElement).closest("input,textarea")) return;
                  e.preventDefault();
                  p.onEscape();
                }}
              >
                {content(d)}
                {dropZone()}
              </div>
            )}
          </Show>
          <Show when={shown() || diffOf(shownId())} fallback={<Show when={!onDiff()}>{p.empty()}</Show>}>
            {(_) => (
              <div class={cls("flex min-h-0 flex-1 flex-col", onDiff() && "hidden")}>
                <Show when={shownGroup() && !wide()}>
                  <div class="flex shrink-0 gap-1 overflow-x-auto border-b border-line bg-panel px-2 py-1" role="tablist" aria-label="Panes">
                    <For each={paneIds()}>
                      {(id) => (
                        <button
                          role="tab"
                          aria-selected={id === shownId()}
                          class={cls("flex h-6 min-w-0 max-w-40 items-center gap-1.5 rounded-md px-2 text-xs", id === shownId() ? "bg-raised text-fg shadow-soft" : "text-fg-3")}
                          onClick={() => focusPaneKey(id)}
                        >
                          {iconOf(id, 12, id === shownId())}
                          <span class="truncate">{titleOf(id)}</span>
                        </button>
                      )}
                    </For>
                  </div>
                </Show>
                <div ref={area} class="relative min-h-0 flex-1">
                  <For each={paneIds()}>
                    {(id) => {
                      const rect = () => view().panes.find((r) => r.id === id);
                      const pw = () => winOf(id);
                      const focused = () => id === shownId();
                      const keys = () => focused() && !onDiff();
                      const tool = "grid size-5 shrink-0 place-items-center rounded text-fg-3 hover:bg-hover hover:text-fg";
                      return (
                        <div
                          data-pane={id}
                          tabIndex={-1}
                          class={cls("absolute flex flex-col outline-none", !rect() && "hidden")}
                          style={rect() ? box(rect()!) : undefined}
                          onPointerDown={() => focusPane(id)}
                        >
                          <Show when={shownGroup() && wide()}>
                            <div
                              class={cls(
                                "flex h-6 shrink-0 cursor-grab select-none items-center gap-1.5 border-b pl-1 pr-0.5 text-xs",
                                focused() ? "border-accent/40 bg-accent/10 text-fg" : "border-line bg-panel text-fg-3",
                              )}
                              onPointerDown={(e) => startPaneDrag(e, id)}
                              onDblClick={(e) => !(e.target as Element).closest("button") && toggleMax(id)}
                              title="Drag to move it. Drop it on the tab row for its own tab."
                            >
                              <Grip size={12} class="shrink-0 text-fg-3" />
                              {iconOf(id, 12, focused())}
                              <span class="min-w-0 flex-1 truncate">{titleOf(id)}</span>
                              <button class={cls(tool, "ml-auto")} onClick={() => toggleMax(id)} aria-label={shownGroup()?.max ? "Restore (Ctrl . M)" : "Maximize (Ctrl . M)"} title={shownGroup()?.max ? "Restore (Ctrl . M)" : "Maximize (Ctrl . M)"}>
                                <Show when={shownGroup()?.max} fallback={<Maximize size={11} />}>
                                  <Minimize size={11} />
                                </Show>
                              </button>
                              <button class={tool} onClick={() => unsplit(p.host, id)} aria-label="Move to its own tab (Ctrl . !)" title="Move to its own tab (Ctrl . !)">
                                <PopOut size={11} />
                              </button>
                              <button class={tool} onClick={() => (pw() ? closeWindow(pw()!) : closeDiffTab(id))} aria-label="Close" title="Close">
                                <X size={11} />
                              </button>
                            </div>
                          </Show>
                          <div class="min-h-0 flex-1">
                            <Show
                              when={pw()}
                              fallback={
                                <Show when={diffOf(id)} keyed fallback={<div class="grid h-full place-items-center" />}>
                                  {(d) => content(d)}
                                </Show>
                              }
                            >
                              {(x) => p.windows!.pane(x(), keys())}
                            </Show>
                          </div>
                        </div>
                      );
                    }}
                  </For>
                  <Index each={view().dividers}>
                    {(d) => (
                      <div
                        role="separator"
                        aria-orientation={d().dir === "row" ? "vertical" : "horizontal"}
                        title="Drag to resize. Double-click for equal sizes."
                        class={cls(
                          "group/div absolute z-10 flex justify-center",
                          d().dir === "row" ? "w-[7px] -translate-x-1/2 cursor-col-resize" : "h-[7px] -translate-y-1/2 cursor-row-resize flex-col",
                        )}
                        style={
                          d().dir === "row"
                            ? { left: pct(d().group.x + d().at * d().group.w), top: pct(d().group.y), height: pct(d().group.h) }
                            : { top: pct(d().group.y + d().at * d().group.h), left: pct(d().group.x), width: pct(d().group.w) }
                        }
                        onPointerDown={(e) => startResize(e, d())}
                        onDblClick={() => evenSizes(d())}
                      >
                        <div class={cls("bg-line transition-colors group-hover/div:bg-accent/60", d().dir === "row" ? "h-full w-px" : "h-px w-full", resizing() && "bg-accent/60")} />
                      </div>
                    )}
                  </Index>
                  {dropZone()}
                </div>
              </div>
            )}
          </Show>
          <Show when={carry()?.drop && "all" in carry()!.drop!}>
            <div class="pointer-events-none absolute inset-2 z-20 rounded-md border-2 border-accent bg-accent/15" />
          </Show>
        </main>
        <Show when={carry()}>
          {(c) => (
            <div
              class="pointer-events-none fixed z-50 flex max-w-56 items-center gap-1.5 rounded-lg border border-line-strong bg-raised px-2 py-1 text-sm text-fg shadow-float"
              style={{ left: `${c().x + 14}px`, top: `${c().y + 14}px` }}
            >
              <Columns size={12} class="shrink-0 text-accent" />
              <span class="truncate">{c().label ?? titleOf(c().id)}</span>
            </div>
          )}
        </Show>
        {p.side}
      </div>
    </div>
  );
}
