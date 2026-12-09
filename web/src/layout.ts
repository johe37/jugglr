import { createEffect, createRoot, createSignal, on, untrack } from "solid-js";
import { readStored, route, state, writeStored, type Route } from "./store";
import { atLeastLg } from "./util";
import { panelItems, railItems } from "./plugins";
import { MAX_PANES, insert, leaves, normalize, remove, type Edge, type Node } from "./splits";

export function stored(key: string, fallback: boolean) {
  const v = readStored(key);
  const [get, set] = createSignal(v === null ? fallback : v === "1");
  const put = (value: boolean) => {
    set(value);
    writeStored(key, value ? "1" : "0");
  };
  return [get, put] as const;
}

const [focus, setFocus] = stored("focus", false);
const [navHidden, setNavHidden] = stored("nav-hidden", false);
const [panelHidden, setPanelHidden] = stored("panel-hidden", readStored("panel") === "closed");
/** A core tab (agents, files, git, ci) or one a plugin adds. */
export type PanelTab = string;
const savedTab = readStored("panel-tab");
// Memory was a tab of its own; it is a view of the Agents tab now.
const [panelTab, setTab] = createSignal<PanelTab>(savedTab && savedTab !== "memory" ? savedTab : savedTab === "memory" ? "agents" : readStored("panel-files") === "1" ? "files" : "git");
export type AgentsView = "sessions" | "memory";
const [agentsView, setView] = createSignal<AgentsView>((readStored("agents-view") ?? (savedTab === "memory" ? "memory" : "sessions")) === "memory" ? "memory" : "sessions");
export { agentsView };
export function setAgentsView(v: AgentsView) {
  setView(v);
  writeStored("agents-view", v);
}
export { panelTab };
export function setPanelTab(t: PanelTab) {
  setTab(t);
  writeStored("panel-tab", t);
}

const CORE_TABS: PanelTab[] = ["agents", "files", "git", "skills", "servers", "ci"];
// The saved order may name tabs of plugins that are off; they keep their place for when they come back.
const [savedTabs, setTabs] = createSignal<PanelTab[]>((readStored("panel-tabs") ?? "").split(",").filter((t, i, all) => t && all.indexOf(t) === i));
export const panelTabs = (): PanelTab[] => {
  const all = [...CORE_TABS, ...panelItems().map((x) => x.id)];
  const saved = savedTabs().filter((t) => all.includes(t));
  return [...saved, ...all.filter((t) => !saved.includes(t))];
};
/** Put tab right before another tab, or last without one. */
export function movePanelTab(tab: PanelTab, before: PanelTab | null) {
  const rest = panelTabs().filter((t) => t !== tab);
  const i = before ? rest.indexOf(before) : -1;
  const next = i < 0 ? [...rest, tab] : [...rest.slice(0, i), tab, ...rest.slice(i)];
  if (next.join() === panelTabs().join()) return;
  const keep = [...next, ...savedTabs().filter((t) => !next.includes(t))];
  setTabs(keep);
  writeStored("panel-tabs", keep.join(","));
}

export { focus };
export const toggleFocus = () => setFocus(!focus());

// In focus mode a toggle leaves focus and shows the part, as that is what you see change.
function toggler(hidden: () => boolean, setHidden: (v: boolean) => void) {
  return () => {
    if (focus()) {
      setFocus(false);
      setHidden(false);
    } else setHidden(!hidden());
  };
}

export const showNav = () => !navHidden() && !focus();
export const showPanel = () => !panelHidden() && !focus();
const flipNav = toggler(navHidden, setNavHidden);
// Floating, the sidebar opens over the page for a moment and leaves the saved state alone.
const [peek, setPeek] = createSignal(false);
export { peek, setPeek };
export const toggleNav = () => (focus() || docked() ? flipNav() : setPeek(!peek()));

/** The part of the app the left rail has picked. A part with a list shows it in the sidebar. */
/** A core part (workspaces, agents, skills, scheduled, dev servers, insights) or a plugin's rail item, by id. */
export type Section = string;
export const section = (): Section => {
  const r = route();
  if (r.view === "agents" || r.view === "insights" || r.view === "servers" || r.view === "skills" || r.view === "scheduled" || r.view === "plugins") return r.view;
  return railItems().find((x) => x.owns(r))?.id ?? "workspaces";
};
export const hasSidebar = () => section() === "workspaces" || !!railItems().find((x) => x.id === section())?.sidebar;

// The element a page fills with its own list, as GitLab does; null while no sidebar shows.
export const [sidebarSlot, setSidebarSlot] = createSignal<HTMLElement | null>(null);

const CORE_SECTIONS: Section[] = ["workspaces", "agents", "skills", "scheduled", "servers", "insights"];
const [savedSections, setSectionOrder] = createSignal<Section[]>((readStored("rail-order") ?? "").split(",").filter((s, i, all) => s && all.indexOf(s) === i));
export const sectionOrder = (): Section[] => {
  const all = [...CORE_SECTIONS, ...railItems().map((x) => x.id)];
  const saved = savedSections().filter((s) => all.includes(s));
  return [...saved, ...all.filter((s) => !saved.includes(s))];
};
/** Put a rail icon right before another one, or last without one. */
export function moveSection(s: Section, before: Section | null) {
  const rest = sectionOrder().filter((x) => x !== s);
  const i = before ? rest.indexOf(before) : -1;
  const next = i < 0 ? [...rest, s] : [...rest.slice(0, i), s, ...rest.slice(i)];
  if (next.join() === sectionOrder().join()) return;
  const keep = [...next, ...savedSections().filter((x) => !next.includes(x))];
  setSectionOrder(keep);
  writeStored("rail-order", keep.join(","));
}

// Kept across reloads, so the start page opens the workspace you left.
let lastWorkspace: Route | null = ((name) => (name ? { view: "workspace", name, window: null } : null))(readStored("last-workspace"));
createRoot(() =>
  createEffect(() => {
    const r = route();
    if (r.view !== "workspace" && r.view !== "agent" && r.view !== "open") return;
    lastWorkspace = r;
    if (r.view === "workspace") writeStored("last-workspace", r.name);
  }),
);

/** A click on a rail icon. On the part shown it folds the sidebar, as in VS Code; elsewhere it goes there with the sidebar out. */
export function pickSection(s: Section, there: () => void) {
  if (s === section()) return hasSidebar() && toggleNav();
  if (navHidden() && !focus()) setNavHidden(false);
  there();
}

/** Back to the workspace or chat shown last, else the first workspace. */
export function workspaceRoute(): Route | null {
  const r = lastWorkspace;
  if (r?.view === "workspace") {
    const ws = state.workspaces.find((w) => w.name === r.name);
    if (ws) return ws.windows.some((w) => w.id === r.window) ? r : { ...r, window: null };
  } else if (r?.view === "agent" && state.agents.some((a) => a.key === r.key)) return r;
  const ws = state.workspaces.find((w) => w.path !== state.chat_dir) ?? state.workspaces[0];
  return ws ? { view: "workspace", name: ws.name, window: null } : null;
}
export const togglePanel = toggler(panelHidden, setPanelHidden);

export const RAIL_WIDTH = 48;
// The narrowest a page may get before the sidebar floats over it instead of pushing it.
const MAIN_MIN = 640;
const [winWidth, setWinWidth] = createSignal(window.innerWidth);
window.addEventListener("resize", () => setWinWidth(window.innerWidth));

/** Whether the sidebar sits beside the page. */
export const docked = () => {
  const r = route();
  let rest = winWidth() - RAIL_WIDTH - (hasSidebar() ? navWidth.width() : 0);
  if (r.view === "workspace" && atLeastLg()) rest -= RAIL_WIDTH + (showPanel() ? panelWidth.width() : 0);
  return rest >= MAIN_MIN;
};
/** The sidebar lists the windows of each workspace, so the tabs above a workspace are not needed. */
export const showTree = () => showNav() && docked() && hasSidebar();

export interface Resizable {
  width: () => number;
  resizing: () => boolean;
  set: (w: number) => void;
  reset: () => void;
  /** dir is 1 when the column grows as the pointer moves right, -1 when it grows to the left. fold overrides how the column hides. */
  start: (e: PointerEvent, dir: 1 | -1, fold?: Collapse) => void;
}

export type Collapse = { threshold: number; hidden: () => boolean; setHidden: (v: boolean) => void };

/** A column width that the user drags, kept in this browser. */
/** With collapse, a drag below threshold folds the column away and a drag out again brings it back. */
export function resizable(key: string, initial: number, min: number, max: number, collapse?: Collapse): Resizable {
  const clamp = (w: number) => Math.round(Math.min(max, Math.max(min, w)));
  const saved = Number(readStored(key));
  const [width, setWidth] = createSignal(saved ? clamp(saved) : initial);
  const [resizing, setResizing] = createSignal(false);
  const show = () => collapse?.hidden() && collapse.setHidden(false);
  const set = (w: number) => {
    show();
    setWidth(clamp(w));
    writeStored(key, String(width()));
  };
  const start = (e: PointerEvent, dir: 1 | -1, fold = collapse) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const x0 = e.clientX;
    const w0 = fold?.hidden() ? 0 : width();
    // Captured, so a release over an iframe or outside the window still ends the drag.
    // The listeners sit on window: a fold or a docking change can unmount the handle mid-drag,
    // and then its own pointerup and lostpointercapture never arrive.
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      if (ev.buttons === 0) return up();
      const w = w0 + dir * (ev.clientX - x0);
      if (fold) {
        const hide = w < fold.threshold;
        if (hide !== fold.hidden()) fold.setHidden(hide);
        if (hide) return;
      }
      setWidth(clamp(w));
    };
    const ends = ["pointerup", "pointercancel"] as const;
    const up = () => {
      window.removeEventListener("pointermove", move);
      for (const t of ends) window.removeEventListener(t, up);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      setResizing(false);
      writeStored(key, String(width()));
    };
    window.addEventListener("pointermove", move);
    for (const t of ends) window.addEventListener(t, up);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    setResizing(true);
  };
  return { width, resizing, set, reset: () => set(initial), start };
}

// The floating sidebar folds by closing, so the saved state stays as it was.
export const navFloat: Collapse = { threshold: 120, hidden: () => !peek(), setHidden: (v) => setPeek(!v) };
export const navWidth = resizable("nav-width", 248, 200, 480, { threshold: 120, hidden: navHidden, setHidden: setNavHidden });
export const panelWidth = resizable("panel-width", 300, 240, 640, { threshold: 120, hidden: panelHidden, setHidden: setPanelHidden });

// Here, as docked reads the widths above.
createRoot(() => {
  createEffect(on(route, () => setPeek(false), { defer: true }));
  createEffect(on(docked, () => setPeek(false), { defer: true }));
});

/** A tab that shows more than one window. focus is the window shown in the URL when the tab is picked; max fills the tab while set. */
export type SplitGroup = { tree: Node; focus: string; max?: string };

const [splitTabs, setSplitTabs] = createSignal<Record<string, SplitGroup[]>>(
  (() => {
    try {
      return JSON.parse(readStored("split-tabs") ?? "{}");
    } catch {
      return {};
    }
  })(),
);
createRoot(() => createEffect(() => writeStored("split-tabs", JSON.stringify(splitTabs()))));

export const groupsOf = (workspace: string) => splitTabs()[workspace] ?? [];
export const groupOf = (workspace: string, window: string) => groupsOf(workspace).find((g) => leaves(g.tree).includes(window));

/** A window opened into a split is in the tree before the hub lists it; prune must not drop it then. Once listed it is not fresh. */
const fresh = new Map<string, number>();
const FRESH_MS = 10_000;
const recheck = new Map<string, number>();

function setGroups(workspace: string, f: (gs: SplitGroup[]) => SplitGroup[]) {
  setSplitTabs((all) => {
    const gs = f(all[workspace] ?? []).flatMap((g): SplitGroup[] => {
      const ids = leaves(g.tree);
      if (ids.length < 2) return [];
      return [{ tree: g.tree, focus: ids.includes(g.focus) ? g.focus : ids[0], ...(g.max && ids.includes(g.max) ? { max: g.max } : {}) }];
    });
    const { [workspace]: _, ...rest } = all;
    return gs.length ? { ...rest, [workspace]: gs } : rest;
  });
}

const without = (gs: SplitGroup[], window: string) => gs.map((g) => ({ ...g, tree: remove(g.tree, window) ?? g.tree }));

/** Put window on an edge of target. Both leave other groups; window joins target's group or makes one with it. */
export function splitWith(workspace: string, target: string, window: string, edge: Edge): boolean {
  if (target === window) return false;
  const g = groupOf(workspace, target);
  if (g && leaves(g.tree).length >= MAX_PANES && !leaves(g.tree).includes(window)) return false;
  fresh.set(window, Date.now());
  setGroups(workspace, (gs) => {
    const rest = without(gs, window);
    const at = rest.findIndex((x) => leaves(x.tree).includes(target));
    if (at < 0) return [...rest, { tree: insert({ leaf: target }, target, window, edge), focus: window }];
    return rest.map((x, i) => (i === at ? { ...x, tree: insert(x.tree, target, window, edge), focus: window, max: undefined } : x));
  });
  return true;
}

/** Give the window its own tab again. */
export const unsplit = (workspace: string, window: string) => setGroups(workspace, (gs) => without(gs, window));

export function updateGroup(workspace: string, window: string, f: (g: SplitGroup) => SplitGroup) {
  setGroups(workspace, (gs) => gs.map((g) => (leaves(g.tree).includes(window) ? f(g) : g)));
}

/** Drop the windows that closed. */
export function pruneGroups(workspace: string, open: Set<string>) {
  const now = Date.now();
  for (const [id, t] of fresh) if (open.has(id) || now - t > FRESH_MS) fresh.delete(id);
  // A window the hub never lists must go when its time is up, even if nothing else changes then.
  clearTimeout(recheck.get(workspace));
  const waits = untrack(() => groupsOf(workspace)).flatMap((g) => leaves(g.tree)).flatMap((id) => (fresh.has(id) ? [fresh.get(id)!] : []));
  if (waits.length) recheck.set(workspace, window.setTimeout(() => pruneGroups(workspace, open), Math.min(...waits) + FRESH_MS - now + 50));
  const keep = (id: string) => open.has(id) || fresh.has(id);
  if (untrack(() => groupsOf(workspace)).every((g) => leaves(g.tree).every(keep))) return;
  setGroups(workspace, (gs) => gs.flatMap((g) => ((t) => (t ? [{ ...g, tree: t }] : []))(normalize(g.tree, keep))));
}

/** What Ctrl . and the palette can do with the split tab on screen, by prefix key. Null when no split tab shows. */
export type PaneCommand = { label: string; keys: string; run: () => void };
export const [paneCommands, setPaneCommands] = createSignal<Record<string, PaneCommand> | null>(null);
