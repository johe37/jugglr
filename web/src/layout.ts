import { createSignal } from "solid-js";
import { readStored, writeStored } from "./store";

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
const [listHidden, setListHidden] = stored("gitlab-list-hidden", false);
export type PanelTab = "git" | "files" | "agents";
const [panelTab, setTab] = createSignal<PanelTab>(((t) => (t === "files" || t === "agents" ? t : readStored("panel-files") === "1" ? "files" : "git"))(readStored("panel-tab")));
export { panelTab };
export function setPanelTab(t: PanelTab) {
  setTab(t);
  writeStored("panel-tab", t);
}

const PANEL_TABS: PanelTab[] = ["agents", "files", "git"];
const [panelTabs, setTabs] = createSignal<PanelTab[]>(
  ((saved) => [...saved, ...PANEL_TABS.filter((t) => !saved.includes(t))])(
    (readStored("panel-tabs") ?? "").split(",").filter((t, i, all): t is PanelTab => PANEL_TABS.includes(t as PanelTab) && all.indexOf(t) === i),
  ),
);
export { panelTabs };
/** Put tab right before another tab, or last without one. */
export function movePanelTab(tab: PanelTab, before: PanelTab | null) {
  const rest = panelTabs().filter((t) => t !== tab);
  const i = before ? rest.indexOf(before) : -1;
  const next = i < 0 ? [...rest, tab] : [...rest.slice(0, i), tab, ...rest.slice(i)];
  if (next.join() === panelTabs().join()) return;
  setTabs(next);
  writeStored("panel-tabs", next.join(","));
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
export const showList = () => !listHidden() && !focus();
export const toggleNav = toggler(navHidden, setNavHidden);
export const togglePanel = toggler(panelHidden, setPanelHidden);
export const toggleList = toggler(listHidden, setListHidden);

export interface Resizable {
  width: () => number;
  resizing: () => boolean;
  set: (w: number) => void;
  reset: () => void;
  /** dir is 1 when the column grows as the pointer moves right, -1 when it grows to the left. */
  start: (e: PointerEvent, dir: 1 | -1) => void;
}

/** A column width that the user drags, kept in this browser. */
export function resizable(key: string, initial: number, min: number, max: number): Resizable {
  const clamp = (w: number) => Math.round(Math.min(max, Math.max(min, w)));
  const saved = Number(readStored(key));
  const [width, setWidth] = createSignal(saved ? clamp(saved) : initial);
  const [resizing, setResizing] = createSignal(false);
  const set = (w: number) => {
    setWidth(clamp(w));
    writeStored(key, String(width()));
  };
  const start = (e: PointerEvent, dir: 1 | -1) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const x0 = e.clientX;
    const w0 = width();
    // Captured, so a release over an iframe or outside the window still ends the drag.
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      if (ev.buttons === 0) return up();
      setWidth(clamp(w0 + dir * (ev.clientX - x0)));
    };
    const ends = ["pointerup", "pointercancel", "lostpointercapture"] as const;
    const up = () => {
      el.removeEventListener("pointermove", move);
      for (const t of ends) el.removeEventListener(t, up);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      setResizing(false);
      writeStored(key, String(width()));
    };
    el.addEventListener("pointermove", move);
    for (const t of ends) el.addEventListener(t, up);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    setResizing(true);
  };
  return { width, resizing, set, reset: () => set(initial), start };
}

export const navWidth = resizable("nav-width", 248, 200, 480);
export const panelWidth = resizable("panel-width", 300, 240, 640);
