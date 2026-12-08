import { createSignal } from "solid-js";
import { railItems } from "./plugins";
import { forward } from "./components/Overlays";
import { act, setPrefix, closeDiff, closeWindow, closeWorkspace, diffTabs, go, hasAgent, isDiff, newChat, noAgent, openPalette, route, setComposer, setHelpOpen, setSettingsOpen, state, store, toast, agentRoute } from "./store";
import { toggleFocus, toggleNav, togglePanel } from "./layout";
import { TERM_SIZES, setTermFontSize, termFontSize } from "./settings";
import { eventCombos, parseKeys } from "./keybindings";

export { keyCaps } from "./keybindings";

/**
 * Shortcuts with ⌘ for the desktop app. A browser keeps most ⌘ keys for itself, so the page
 * only binds them when the app says it runs it. The app passes the user's keybindings.json.
 */

declare global {
  interface Window {
    __JUGGLR_DESKTOP__?: { keys?: string };
    /** Set by the desktop app when it reaches the hub over ssh; it names the app's port forwards. */
    __JUGGLR_CLIENT__?: string;
    __jugglrSetKeys?: (text: string) => void;
  }
}

export const desktop = typeof window !== "undefined" && !!window.__JUGGLR_DESKTOP__;

type Command = { group: string; label: string; run: () => void };

function here() {
  const r = route();
  if (r.view !== "workspace") return null;
  const ws = state.workspaces.find((w) => w.name === r.name);
  return ws ? { ws, window: r.window } : null;
}

function newWindow(kind: "agent" | "shell") {
  const h = here();
  if (!h) return toast("Open a workspace first", true);
  if (kind === "agent" && !hasAgent()) return toast(noAgent(), true);
  void act({ type: "new_window", workspace: h.ws.name, kind }, { key: `new:${kind}`, quiet: true }).then((r) => {
    if (r.ok && r.window) go({ view: "workspace", name: h.ws.name, window: r.window });
  });
}

/** With no tab left, ⌘W closes the workspace itself, after the usual question. */
function closeCurrent() {
  const h = here();
  if (!h) return;
  if (!h.window) {
    if (!h.ws.windows.length && !diffTabs()[h.ws.name]?.length) closeWorkspace(h.ws);
    return;
  }
  if (isDiff(h.window)) return closeDiff(h.ws.name, h.window);
  const w = h.ws.windows.find((x) => x.id === h.window);
  if (w) closeWindow(h.ws, w);
}

function nextWaiting() {
  const list = store.waiting();
  if (!list.length) return toast("No agent waits for you");
  const h = here();
  const cur = h ? list.findIndex((a) => a.window === h.window) : -1;
  go(agentRoute(list[(cur + 1) % list.length]));
}

function fontStep(by: number) {
  const i = TERM_SIZES.indexOf(termFontSize());
  setTermFontSize(TERM_SIZES[Math.max(0, Math.min(TERM_SIZES.length - 1, (i < 0 ? TERM_SIZES.indexOf(13) : i) + by))]);
}

/** The page has no line to the app; the app cancels this navigation and zooms the window. */
const zoom = (how: "in" | "out" | "reset") => () => location.assign(`/__jugglr/zoom/${how}`);

/** Views that keep state of their own still get their single key, as if typed outside a text field. */
const press = (key: string, shiftKey = false) => () => forward({ key, shiftKey });
/** The workspace's Alt keys, which go by tab: a split tab holds several windows. */
const alt = (key: string, code: string, shiftKey = false) => () => forward({ key, code, altKey: true, shiftKey });

export const COMMANDS: Record<string, Command> = {
  palette: { group: "App", label: "Search and run anything", run: () => openPalette() },
  "agent.new": { group: "App", label: "New agent with a task", run: () => setComposer({ path: here()?.ws.path ?? null }) },
  "chat.new": { group: "App", label: "New chat", run: () => newChat() },
  "workspace.open": { group: "App", label: "Open a workspace", run: () => openPalette("open") },
  "agent.nextWaiting": { group: "App", label: "Next agent that needs you", run: nextWaiting },
  "go.agents": { group: "App", label: "Go to agents", run: () => go({ view: "agents" }) },
  "go.insights": { group: "App", label: "Go to insights", run: () => go({ view: "insights" }) },
  "go.gitlab": { group: "App", label: "Go to GitLab", run: () => ((x) => x && go(x.to()))(railItems().find((r) => r.id === "gitlab")) },
  "sidebar.toggle": { group: "App", label: "Collapse or expand the sidebar", run: toggleNav },
  "focus.toggle": { group: "App", label: "Focus mode", run: toggleFocus },
  "prefix.menu": { group: "App", label: "Shortcut menu", run: () => setPrefix("") },
  settings: { group: "App", label: "Settings", run: () => setSettingsOpen(true) },
  help: { group: "App", label: "Keyboard shortcuts", run: () => setHelpOpen(true) },
  "window.new.terminal": { group: "Workspace", label: "New terminal", run: () => newWindow("shell") },
  "window.new.agent": { group: "Workspace", label: "New Claude", run: () => newWindow("agent") },
  "window.close": { group: "Workspace", label: "Close the window or diff, or the empty workspace", run: closeCurrent },
  "window.next": { group: "Workspace", label: "Next tab", run: press("]") },
  "window.prev": { group: "Workspace", label: "Previous tab", run: press("[") },
  ...Object.fromEntries(
    [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => [`window.${n}`, { group: "Workspace", label: `Tab ${n}`, run: alt(`${n}`, `Digit${n}`) }]),
  ),
  "window.moveLeft": { group: "Workspace", label: "Move the tab left", run: alt("ArrowLeft", "ArrowLeft", true) },
  "window.moveRight": { group: "Workspace", label: "Move the tab right", run: alt("ArrowRight", "ArrowRight", true) },
  "panel.toggle": { group: "Workspace", label: "Hide or show the side panel", run: togglePanel },
  "file.find": { group: "Workspace", label: "Find a file", run: press("f") },
  "agent.toggleView": { group: "Workspace", label: "Chat or terminal for an agent", run: press("v") },
  "agent.reply": { group: "Workspace", label: "Write in the chat's reply box", run: press("r") },
  "agent.markDone": { group: "Workspace", label: "Mark the agent done", run: press("m") },
  "view.zoomIn": { group: "View", label: "Zoom in", run: zoom("in") },
  "view.zoomOut": { group: "View", label: "Zoom out", run: zoom("out") },
  "view.zoomReset": { group: "View", label: "Actual size", run: zoom("reset") },
  "terminal.fontBigger": { group: "Terminal", label: "Bigger text", run: () => fontStep(1) },
  "terminal.fontSmaller": { group: "Terminal", label: "Smaller text", run: () => fontStep(-1) },
  "terminal.fontReset": { group: "Terminal", label: "Default text size", run: () => setTermFontSize(13) },
};

/** No defaults on the keys that edit text: ⌘ A/C/V/X/Z, ⌘ ←/→ and ⌘ ⌫. */
export const DEFAULT_KEYS: Record<string, string> = {
  "cmd+k": "palette",
  "cmd+shift+p": "palette",
  "cmd+n": "agent.new",
  "cmd+shift+n": "chat.new",
  "cmd+o": "workspace.open",
  "cmd+j": "agent.nextWaiting",
  "cmd+shift+a": "go.agents",
  "cmd+shift+i": "go.insights",
  "cmd+shift+l": "go.gitlab",
  "cmd+b": "sidebar.toggle",
  "cmd+shift+enter": "focus.toggle",
  "cmd+,": "settings",
  "cmd+/": "help",
  "cmd+t": "window.new.terminal",
  "cmd+shift+c": "window.new.agent",
  "cmd+w": "window.close",
  "cmd+shift+]": "window.next",
  "cmd+shift+[": "window.prev",
  "ctrl+tab": "window.next",
  "ctrl+shift+tab": "window.prev",
  ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => [`cmd+${n}`, `window.${n}`])),
  "cmd+alt+shift+left": "window.moveLeft",
  "cmd+alt+shift+right": "window.moveRight",
  "cmd+alt+b": "panel.toggle",
  "cmd+p": "file.find",
  "cmd+shift+v": "agent.toggleView",
  "cmd+r": "agent.reply",
  "cmd+=": "view.zoomIn",
  "cmd+shift+=": "view.zoomIn",
  "cmd+-": "view.zoomOut",
  "cmd+0": "view.zoomReset",
};

const [bindings, setBindings] = createSignal<Map<string, string>>(new Map());
export { bindings };

function load(text: string) {
  const { keys, errors } = parseKeys(text, DEFAULT_KEYS, (c) => c in COMMANDS);
  setBindings(keys);
  if (errors.length) toast(errors.join(". "), true);
}

/** The keys bound to a command, for menus and the help. */
export function keysFor(command: string): string[] {
  return [...bindings()].filter(([, c]) => c === command).map(([k]) => k);
}

/** Held down, these repeat; the others run once per press. */
const REPEATS = new Set(["window.next", "window.prev", "view.zoomIn", "view.zoomOut", "terminal.fontBigger", "terminal.fontSmaller"]);

const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock"]);

/** Runs before every other key handler, terminals included, so a bound key never reaches them. */
export function installKeymap() {
  if (!desktop) return;
  load(window.__JUGGLR_DESKTOP__?.keys ?? "");
  window.__jugglrSetKeys = load;
  window.addEventListener(
    "keydown",
    (e) => {
      if (!e.isTrusted || e.isComposing || MODIFIER_KEYS.has(e.key)) return;
      const map = bindings();
      const command = eventCombos(e).map((c) => map.get(c)).find(Boolean);
      if (!command) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!e.repeat || REPEATS.has(command)) COMMANDS[command].run();
    },
    true,
  );
}
