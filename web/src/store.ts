import { batch, createEffect, createMemo, createRoot, createSignal, untrack } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { post, wsURL, type Action, type ActionResult, type Agent, type Commit, type ScheduleDraft, type State, type Win, type Workspace } from "./api";
import { apply, choiceLabel, isChoice, resolve, withAccent } from "./themes";
import { accentColor, agentView, connectSettings, lastAgentView, notifyFinished, notifyInFocus, notifySound, notifyWaiting, saveScope, saver, settingProblems, settingsArrived } from "./settings";
import { STATUS, alive } from "./util";
import { voiceTurn } from "./voice";

const EMPTY: State = {
  workspaces: [],
  agents: [],
  activity: {},
  ws_tokens: {},
  usage: null,
  agent: { command: "claude", name: "claude", label: "Claude", claude: true, installed: true, known: [] },
  gitlab: { enabled: false, loading: false, errors: [], reviews: [], authored: [], assigned: [], issues: [], todos: [] },
  servers: [],
  forwards: {},
  hostname: "",
  plugins: {},
  github: null,
  closed: [],
  schedules: { folder: "", roots: [], untrusted_roots: [], schedules: [], runs: [] },
  chat_dir: "~/chats",
  web_theme: readStored("config-theme") ?? "jugglr",
  web: (() => {
    try {
      return JSON.parse(readStored("config-web") ?? "{}");
    } catch {
      return {};
    }
  })(),
  home: "",
  warnings: [],
  version: "",
  commit: "",
};

export const [state, setState] = createStore<State>(structuredClone(EMPTY));
export const [connection, setConnection] = createSignal<"connecting" | "live" | "offline">("connecting");
export const [loaded, setLoaded] = createSignal(false);

/** A clock for "3m ago" labels; one tick for the whole page. */
export const [now, setNow] = createSignal(Date.now());
setInterval(() => setNow(Date.now()), 1000);

// ---- Routing: the URL always says what is on screen, so Back and reload work.

export type Route =
  | { view: "home" }
  | { view: "agents" }
  | { view: "insights" }
  | { view: "plugins" }
  | { view: "servers" }
  | { view: "skills" }
  | { view: "scheduled" }
  | { view: "github" }
  | { view: "gitlab"; key: string | null }
  | { view: "workspace"; name: string; window: string | null }
  | { view: "agent"; key: string }
  | { view: "open"; path: string };

function parse(hash: string): Route {
  const parts = hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent);
  switch (parts[0]) {
    case "agents":
      return { view: "agents" };
    case "insights":
      return { view: "insights" };
    case "plugins":
      return { view: "plugins" };
    case "servers":
      return { view: "servers" };
    case "skills":
      return { view: "skills" };
    case "scheduled":
      return { view: "scheduled" };
    case "github":
      return { view: "github" };
    case "gitlab":
      return { view: "gitlab", key: parts.slice(1).join("/") || null };
    case "w":
      if (parts[1]) return { view: "workspace", name: parts[1], window: parts[2] || null };
      break;
    case "a":
      if (parts[1]) return { view: "agent", key: parts.slice(1).join("/") };
      break;
    case "open":
      if (parts[1]) return { view: "open", path: parts.slice(1).join("/") };
      break;
  }
  return { view: "home" };
}

export function href(r: Route): string {
  switch (r.view) {
    case "home":
      return "#/";
    case "agents":
      return "#/agents";
    case "insights":
      return "#/insights";
    case "plugins":
      return "#/plugins";
    case "servers":
      return "#/servers";
    case "skills":
      return "#/skills";
    case "scheduled":
      return "#/scheduled";
    case "github":
      return "#/github";
    case "gitlab":
      return r.key ? `#/gitlab/${encodeURIComponent(r.key)}` : "#/gitlab";
    case "workspace":
      return `#/w/${encodeURIComponent(r.name)}${r.window ? "/" + encodeURIComponent(r.window) : ""}`;
    case "agent":
      return `#/a/${encodeURIComponent(r.key)}`;
    case "open":
      return `#/open/${encodeURIComponent(r.path)}`;
  }
}

export const [route, setRoute] = createSignal<Route>(parse(location.hash));
window.addEventListener("hashchange", () => setRoute(parse(location.hash)));

/** The window last shown in each workspace, so coming back opens it again. */
const lastWindows: Record<string, string> = (() => {
  try {
    return JSON.parse(readStored("last-windows") ?? "{}");
  } catch {
    return {};
  }
})();
export const lastWindow = (workspace: string): string | undefined => lastWindows[workspace];
export function forgetLastWindow(workspace: string) {
  if (!(workspace in lastWindows)) return;
  delete lastWindows[workspace];
  writeStored("last-windows", JSON.stringify(lastWindows));
}
createRoot(() =>
  createEffect(() => {
    const r = route();
    if (r.view !== "workspace" || !r.window || isDiff(r.window) || lastWindows[r.name] === r.window) return;
    lastWindows[r.name] = r.window;
    writeStored("last-windows", JSON.stringify(lastWindows));
  }),
);

export function go(r: Route, replace = false) {
  const h = href(r);
  if (location.hash === h) return;
  if (replace) history.replaceState(null, "", h);
  else location.hash = h;
  setRoute(parse(h));
}

/** Show a window once the hub's state has it, so the view never opens on a window it can't draw yet. */
export function goWhenShown(workspace: string, window: string): Promise<void> {
  const has = () => state.workspaces.some((w) => w.name === workspace && w.windows.some((x) => x.id === window));
  return new Promise((done) => {
    createRoot((dispose) => {
      const finish = () => {
        clearTimeout(t);
        dispose();
        go({ view: "workspace", name: workspace, window });
        done();
      };
      const t = setTimeout(finish, 4000);
      createEffect(() => has() && untrack(finish));
    });
  });
}

/** Where an agent lives: its window in a workspace, or its own page. */
export function agentRoute(a: Agent): Route {
  if (a.workspace && a.window) return { view: "workspace", name: a.workspace, window: a.window };
  return { view: "agent", key: a.key };
}

// ---- Toasts

export interface Toast {
  id: number;
  text: string;
  error: boolean;
  action?: { label: string; run: () => void };
}
export const [toasts, setToasts] = createSignal<Toast[]>([]);
let toastId = 0;

export function toast(text: string, error = false, action?: Toast["action"]) {
  const id = ++toastId;
  setToasts((t) => [...t.slice(-3), { id, text, error, action }]);
  setTimeout(() => dismiss(id), error || action ? 8000 : 3500);
}
export function dismiss(id: number) {
  setToasts((t) => t.filter((x) => x.id !== id));
}

// ---- Actions

/** Run an action and report the result; keyed so the same button cannot fire twice at once. */
export const [busy, setBusy] = createSignal<Set<string>>(new Set());
/** The step a long action is at, such as a checkout that clones first, by its busy key. pct is null when unknown. */
export const [progress, setProgress] = createSignal<Record<string, { step: string; pct: number | null; seen: string[] }>>({});

export function isBusy(key: string) {
  return busy().has(key);
}

export async function act(action: Action, opts: { key?: string; quiet?: boolean } = {}): Promise<ActionResult> {
  const key = opts.key ?? JSON.stringify(action);
  // Untracked, so an effect that acts does not run again each time busy changes.
  if (untrack(busy).has(key)) return { ok: false };
  setBusy((b) => new Set(b).add(key));
  const shown = answer(action);
  try {
    const r = await post(action);
    if (shown) settle(shown, r.ok);
    if (!r.ok) toast(r.error ?? "Something went wrong", true);
    else if (r.message && !opts.quiet) toast(r.message);
    return r;
  } finally {
    setBusy((b) => {
      const n = new Set(b);
      n.delete(key);
      return n;
    });
    if (key in progress()) setProgress(({ [key]: _, ...rest }) => rest);
  }
}

/** Worktree branches being made, by the workspace they come from. An entry stays until the hub's state has the new workspace, or the start fails. */
export const [creating, setCreating] = createSignal<Record<string, { branch: string; workspace?: string }>>({});

const dropCreating = (parent: string) => setCreating(({ [parent]: _, ...rest }) => rest);

export async function startBranch(parent: string, branch: string): Promise<ActionResult> {
  setCreating((c) => ({ ...c, [parent]: { branch } }));
  const r = await act({ type: "start_branch", workspace: parent, branch }, { key: `start_branch:${parent}` });
  const workspace = r.ok ? r.workspace : null;
  if (workspace && !raw?.workspaces.some((w) => w.name === workspace)) setCreating((c) => ({ ...c, [parent]: { branch, workspace } }));
  else dropCreating(parent);
  return r;
}

// ---- Live state

/** What a close removes, hidden at once. An entry stays until the hub's state no longer has it, or the close fails. */
const hidden = { workspaces: new Map<string, { done: boolean }>(), windows: new Map<string, { done: boolean }>() };
let raw: State | null = null;

/** Agents answered from here, shown with their next status at once. An entry ends when the hub reports the agent anew, or the answer fails. */
const answered = new Map<string, { status: Agent["status"]; ts: number }>();

function answer(action: Action): [string, { status: Agent["status"]; ts: number }] | null {
  if (action.type !== "approve" && action.type !== "deny" && action.type !== "reply" && action.type !== "mark_done") return null;
  const a = raw?.agents.find((x) => x.key === action.agent);
  if (!a || (a.status !== "waiting" && !(action.type === "reply" && a.status === "idle"))) return null;
  const entry = { status: action.type === "mark_done" ? ("idle" as const) : ("working" as const), ts: a.timestamp };
  answered.set(a.key, entry);
  show(["agents"]);
  return [a.key, entry];
}

function settle([key, entry]: [string, { status: Agent["status"]; ts: number }], ok: boolean) {
  const drop = () => answered.get(key) === entry && (answered.delete(key), show(["agents"]));
  // A hub that never reports the agent again would otherwise keep the guess for good.
  if (ok) setTimeout(drop, 15000);
  else drop();
}

/** Window order per workspace after a move, shown at once. An entry stays until the hub's state has that order, or the move fails. */
const orders = new Map<string, { ids: string[]; done: boolean }>();

function ordered(w: Workspace): Workspace {
  const o = orders.get(w.name);
  if (!o) return w;
  const rank = (id: string) => {
    const i = o.ids.indexOf(id);
    return i < 0 ? o.ids.length : i;
  };
  return { ...w, windows: [...w.windows].sort((a, b) => rank(a.id) - rank(b.id)) };
}

function visible(s: State): State {
  if (!hidden.workspaces.size && !hidden.windows.size && !orders.size && !answered.size) return s;
  const gone = (ws: string | null, win: string | null) => (ws !== null && hidden.workspaces.has(ws)) || (win !== null && hidden.windows.has(win));
  return {
    ...s,
    workspaces: s.workspaces
      .filter((w) => !hidden.workspaces.has(w.name))
      .map((w) => (w.windows.some((x) => hidden.windows.has(x.id)) ? { ...w, windows: w.windows.filter((x) => !hidden.windows.has(x.id)) } : w))
      .map(ordered),
    agents: s.agents
      .filter((a) => !(alive(a.status) && gone(a.workspace, a.window)))
      .map((a) => {
        const e = answered.get(a.key);
        return e && e.ts === a.timestamp ? { ...a, status: e.status, needs_permission: false } : a;
      }),
  };
}

function prune(s: State) {
  for (const [parent, c] of Object.entries(creating())) if (c.workspace && s.workspaces.some((w) => w.name === c.workspace)) dropCreating(parent);
  for (const [name, h] of hidden.workspaces) if (h.done && !s.workspaces.some((w) => w.name === name)) hidden.workspaces.delete(name);
  for (const [id, h] of hidden.windows) if (h.done && !s.workspaces.some((w) => w.windows.some((x) => x.id === id))) hidden.windows.delete(id);
  for (const [key, e] of answered) if (s.agents.find((a) => a.key === key)?.timestamp !== e.ts) answered.delete(key);
  for (const [name, o] of orders) {
    const ids = s.workspaces.find((w) => w.name === name)?.windows.map((x) => x.id) ?? [];
    if (o.done && ids.join() === o.ids.filter((id) => ids.includes(id)).join()) orders.delete(name);
  }
}

const setPart = setState as unknown as (key: keyof State, value: unknown) => void;

/** Only the fields named change; a close or a move hides or reorders workspaces and agents. */
function show(keys: (keyof State)[] = ["workspaces", "agents"]) {
  if (!raw) return;
  const v = visible(raw);
  batch(() => {
    for (const k of keys) setPart(k, reconcile(v[k] as object, { key: "key", merge: false }));
  });
}

/** Run an action that closes a workspace or window, and hide it before the hub answers. `before` runs with the hiding, e.g. to leave the page. */
export async function actHiding(
  action: Action,
  what: { workspace?: string; window?: string },
  opts: { key?: string; quiet?: boolean; before?: () => void } = {},
): Promise<ActionResult> {
  const entries: [Map<string, { done: boolean }>, string, { done: boolean }][] = [];
  if (what.workspace) entries.push([hidden.workspaces, what.workspace, { done: false }]);
  if (what.window) entries.push([hidden.windows, what.window, { done: false }]);
  batch(() => {
    for (const [m, k, h] of entries) m.set(k, h);
    opts.before?.();
    show();
  });
  const r = await act(action, opts);
  for (const [m, k, h] of entries) {
    if (r.ok) h.done = true;
    else if (m.get(k) === h) m.delete(k);
  }
  if (raw) prune(raw);
  show();
  return r;
}

/** Put a window right before another one, or last when before is null, and show the new order before the hub answers. */
export async function moveWindow(workspace: string, window: string, before: string | null): Promise<void> {
  const ids = state.workspaces.find((w) => w.name === workspace)?.windows.map((x) => x.id);
  if (!ids || before === window) return;
  const want = ids.filter((id) => id !== window);
  const at = before === null ? want.length : want.indexOf(before);
  if (at < 0) return;
  want.splice(at, 0, window);
  if (want.join() === ids.join()) return;
  const o = { ids: want, done: false };
  orders.set(workspace, o);
  show();
  const r = await act({ type: "move_window", window, before }, { quiet: true });
  if (orders.get(workspace) !== o) return;
  if (!r.ok) orders.delete(workspace);
  else {
    o.done = true;
    // A move made elsewhere at the same time would otherwise keep this order on screen.
    setTimeout(() => orders.get(workspace) === o && (orders.delete(workspace), show()), 5000);
  }
  if (raw) prune(raw);
  show();
}

let socket: WebSocket | null = null;
let retry = 0;
let retryTimer: number | undefined;
const seen = new Map<string, string>();
/** When the events socket last heard from the hub; it pings every 20 s. */
let heardAt = Date.now();
const SILENT_MS = 45_000;

function connect() {
  clearTimeout(retryTimer);
  retryTimer = undefined;
  setConnection(retry === 0 ? "connecting" : "offline");
  const ws = new WebSocket(wsURL("/api/events"));
  socket = ws;
  heardAt = Date.now();
  ws.onopen = () => {
    retry = 0;
    heardAt = Date.now();
    setConnection("live");
    sendFocus();
  };
  ws.onmessage = (ev) => {
    heardAt = Date.now();
    const msg = JSON.parse(ev.data as string);
    if (msg.type === "state" && msg.data) {
      // The hub sends only the fields that changed since its last message on this socket.
      const data = msg.data as Partial<State>;
      const next: State = { ...(raw ?? EMPTY), ...data };
      if (data.agents || data.activity) next.agents = next.agents.map((a) => ({ ...a, activity: next.activity[a.key] ?? 0 }));
      if (data.workspaces || data.ws_tokens) next.workspaces = next.workspaces.map((w) => ({ ...w, tokens: next.ws_tokens[w.name] ?? null }));
      raw = next;
      prune(raw);
      if (data.agents) notifyChanges(raw);
      const parts = new Set(Object.keys(data).map((k) => (k === "activity" ? "agents" : k === "ws_tokens" ? "workspaces" : k)) as (keyof State)[]);
      batch(() => {
        show([...parts]);
        if (data.web) settingsArrived();
        if (data.web_theme !== undefined) themeArrived();
      });
      setLoaded(true);
    } else if (msg.type === "notice") {
      toast(msg.text, msg.error);
    } else if (msg.type === "progress" && busy().has(msg.key)) {
      setProgress((p) => {
        const seen = p[msg.key]?.seen ?? [];
        return { ...p, [msg.key]: { step: msg.step, pct: msg.pct ?? null, seen: seen.includes(msg.step) ? seen : [...seen, msg.step] } };
      });
    }
  };
  ws.onclose = () => {
    if (socket !== ws) return;
    setConnection("offline");
    retry++;
    // A hidden tab waits until it is shown again, so a stopped server does not get a connection attempt forever.
    if (!document.hidden) retryTimer = window.setTimeout(connect, Math.min(30_000, 300 * 2 ** Math.min(retry, 7)));
  };
}
connect();

function reconnectNow() {
  if (!document.hidden && socket?.readyState === WebSocket.CLOSED) connect();
}

/** Opens the events socket again at once, and the terminals' sockets with it. */
export function reconnect() {
  const old = socket;
  retry = 0;
  connect();
  old?.close();
  window.dispatchEvent(new Event("jugglr-reconnect"));
}

// A socket can stay open on a network that dropped it without a close, such as after sleep.
// An attempt through such a network can also stay connecting.
function checkSilent() {
  const s = socket?.readyState;
  if (document.hidden || (s !== WebSocket.OPEN && s !== WebSocket.CONNECTING) || Date.now() - heardAt < SILENT_MS) return;
  reconnect();
}
setInterval(checkSilent, 5000);

// The directory the page shows, so the hub keeps a Claude ready there. Sent after a moment on a
// view, so paging through views starts nothing, and again each minute while the page is open.
const focusPath = createRoot(() =>
  createMemo(() => {
    const r = route();
    if (r.view === "workspace") return state.workspaces.find((w) => w.name === r.name)?.path;
    if (r.view === "agent") return state.agents.find((a) => a.key === r.key)?.path;
    if (r.view === "open") return r.path;
    return undefined;
  }),
);
function sendFocus() {
  const p = focusPath();
  if (p && !document.hidden && socket?.readyState === WebSocket.OPEN) socket.send(`focus:${p}`);
}
let focusTimer: number | undefined;
createRoot(() =>
  createEffect(() => {
    focusPath();
    clearTimeout(focusTimer);
    focusTimer = window.setTimeout(sendFocus, 1000);
  }),
);
setInterval(sendFocus, 60_000);

document.addEventListener("visibilitychange", () => {
  checkSilent();
  if (document.visibilityState === "visible" && socket?.readyState === WebSocket.OPEN) {
    socket.send("refresh");
    sendFocus();
  }
  reconnectNow();
});
// WKWebView does not always send visibilitychange when the Mac wakes.
window.addEventListener("focus", () => {
  checkSilent();
  reconnectNow();
});
window.addEventListener("online", reconnectNow);
// The desktop app sends this when the computer wakes and when its ssh connection is back.
window.addEventListener("jugglr-wake", reconnect);

// ---- Browser notifications for agents that start waiting for you

export const [notifyPermission, setNotifyPermission] = createSignal<NotificationPermission>(
  typeof Notification === "undefined" ? "denied" : Notification.permission,
);

export async function enableNotifications() {
  if (typeof Notification === "undefined") return toast("This browser has no notifications", true);
  const p = await Notification.requestPermission();
  setNotifyPermission(p);
  if (p === "granted") toast("Notifications on: you hear from agents that need you");
  else toast("Notifications are blocked in the browser settings", true);
}

function notifyChanges(next: State) {
  const first = seen.size === 0 && !loaded();
  const keys = new Set(next.agents.map((a) => a.key));
  for (const k of seen.keys()) if (!keys.has(k)) seen.delete(k);
  for (const a of next.agents) {
    const before = seen.get(a.key);
    seen.set(a.key, a.status);
    if (first || before === a.status) continue;
    const ask = a.status === "waiting";
    const finished = a.status === "idle" && before === "working";
    if (!ask && !finished) continue;
    voiceTurn(a);
    if (notifyPermission() !== "granted" || !(ask ? notifyWaiting() : notifyFinished())) continue;
    if (!notifyInFocus() && document.hasFocus() && document.visibilityState === "visible") continue;
    const body = ask ? (a.message ?? "Waiting for you") : (a.reply?.slice(0, 180) ?? "Finished its turn");
    const n = new Notification(`${ask ? "⏳" : "✓"} ${a.name}: ${a.title}`, { body, tag: a.key, silent: !ask || !notifySound() });
    n.onclick = () => {
      window.focus();
      go(agentRoute(a));
      n.close();
    };
  }
}

/** ~/x for paths under home, in any text such as a command line. */
export function tilde(text: string): string {
  return state.home ? text.split(state.home + "/").join("~/") : text;
}

// ---- Derived data

export const store = createRoot(() => {
  const agentsByKey = createMemo(() => new Map(state.agents.map((a) => [a.key, a])));
  const waiting = createMemo(() => state.agents.filter((a) => a.status === "waiting"));
  const live = createMemo(() => state.agents.filter((a) => alive(a.status)));
  const byWorkspace = createMemo(() => {
    const m = new Map<string, Agent[]>();
    for (const a of state.agents) {
      if (!a.workspace || !alive(a.status)) continue;
      const l = m.get(a.workspace) ?? [];
      l.push(a);
      m.set(a.workspace, l);
    }
    return m;
  });
  return { agentsByKey, waiting, live, byWorkspace };
});

export function sortAgents(list: Agent[]): Agent[] {
  return [...list].sort((a, b) => STATUS[a.status].rank - STATUS[b.status].rank || b.timestamp - a.timestamp);
}

// ---- Theme

export function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null; // storage can be blocked
  }
}
export function writeStored(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}

/** Before themes, "theme" held "dark" or "light" for the two Jugglr palettes. */
function readChoice(): string | null {
  const v = readStored("theme");
  if (v === "dark" || v === "light") return `jugglr-${v}`;
  return isChoice(v) ? v : null;
}

const media = window.matchMedia("(prefers-color-scheme: dark)");
const [systemDark, setSystemDark] = createSignal(media.matches);
media.addEventListener("change", (e) => setSystemDark(e.matches));

/** This browser's pick; null follows web_theme in config.toml. */
export const [themeChoice, setThemeChoice] = createSignal<string | null>(readChoice());
/** The theme under the cursor in the theme picker, shown before you pick it. */
export const [themePreview, setThemePreview] = createSignal<string | null>(null);
/** A theme sent to the hub for config.toml, shown until the hub's state has it. */
const [pendingTheme, setPendingTheme] = createSignal<string | null>(null);
const sharedTheme = () => (isChoice(state.web_theme) ? state.web_theme : "jugglr");
export const configTheme = () => pendingTheme() ?? sharedTheme();
export const theme = createRoot(() => {
  const t = createMemo(() => withAccent(resolve(themePreview() ?? themeChoice() ?? configTheme(), systemDark()), accentColor()));
  createEffect(() => apply(t()));
  createEffect(() => writeStored("config-theme", state.web_theme));
  createEffect(() => writeStored("config-web", JSON.stringify(state.web)));
  return t;
});

const themeLanded = () => untrack(pendingTheme) === untrack(sharedTheme);
const themeSaver = saver<string>(
  (choice) => act({ type: "set_web_setting", key: "theme", value: choice === "jugglr" ? null : choice }, { key: "setting:theme", quiet: true }),
  (ok) => (!ok || themeLanded()) && setPendingTheme(null),
);
function themeArrived() {
  if (untrack(pendingTheme) !== null && (themeLanded() || !themeSaver.busy())) setPendingTheme(null);
}

/** Pick a theme where the settings save changes; null drops this browser's pick. */
export function pickTheme(choice: string | null) {
  setThemeChoice(null);
  writeStored("theme", null);
  if (choice === null) return toast(`Theme: ${choiceLabel(configTheme())}, from config.toml`);
  if (saveScope() === "browser") {
    setThemeChoice(choice);
    writeStored("theme", choice);
    return toast(`Theme: ${choiceLabel(choice)}, in this browser only`);
  }
  setPendingTheme(choice);
  themeSaver.save(choice);
  toast(`Theme: ${choiceLabel(choice)}, for every browser`);
}

/** Problems in config.toml: the hub's, and values in [web] that the web app cannot use. */
export const configProblems = () => [...state.warnings, ...settingProblems()];

connectSettings({
  web: () => state.web,
  save: (key, value) => act({ type: "set_web_setting", key, value }, { key: `setting:${key}`, quiet: true }),
});

/** Go to the workspace for path, or to the page that opens one with what you pick. */
export async function openDir(path: string) {
  const r = await act({ type: "open_workspace", path }, { key: `open:${path}`, quiet: true });
  if (!r.ok) return;
  if (r.workspace) go({ view: "workspace", name: r.workspace, window: null });
  else go({ view: "open", path: r.path ?? path });
}

/** What closing the window would stop that Undo cannot bring back, if anything. */
export function stops(w: Win): string | null {
  if (w.kind === "agent") {
    const a = w.agent ? store.agentsByKey().get(w.agent) : undefined;
    return a?.status === "working" ? `“${a.title}” is working` : null;
  }
  if (w.kind === "editor") return `${w.command} in ${w.name} may have unsaved changes`;
  if (w.kind === "process") return `${w.command} runs in ${w.name}`;
  return w.running ? `${w.running} runs in ${w.name}` : null;
}

/** Close the workspace; it goes to the recently closed ones, so Undo opens it again. Always ask first. */
export function closeWorkspace(w: Workspace) {
  const g = w.git;
  if (g?.base) {
    const fate = g.base_ahead ? `${g.branch} keeps its ${g.base_ahead} unmerged commit${g.base_ahead === 1 ? "" : "s"}.` : `${g.branch} is merged into ${g.base}, so the branch goes too.`;
    return ask({
      title: `Close “${w.name}” and remove its worktree?`,
      body: `${fate} Uncommitted changes stop it. Undo cannot bring the worktree back.`,
      confirm: "Close and remove",
      danger: true,
      run: async () => {
        const before = () => {
          const here = route();
          if (here.view === "workspace" && here.name === w.name) go({ view: "home" });
        };
        await actHiding({ type: "close_workspace", workspace: w.name }, { workspace: w.name }, { before });
      },
    });
  }
  const running = w.windows.map(stops).filter((x): x is string => x !== null);
  const n = w.windows.length;
  ask({
    title: `Close workspace “${w.name}”?`,
    body: running.length
      ? `${running.join(". ")}. That stops, and Undo cannot start it again.`
      : n ? `This closes its ${n} window${n === 1 ? "" : "s"}. Undo opens the workspace again.` : "Undo opens it again.",
    confirm: "Close workspace",
    danger: running.length > 0,
    run: () => closeNow(w),
  });
}

async function closeNow(w: Workspace) {
  const before = () => {
    const here = route();
    if (here.view === "workspace" && here.name === w.name) go({ view: "home" });
  };
  const r = await actHiding({ type: "close_workspace", workspace: w.name }, { workspace: w.name }, { quiet: true, before });
  if (!r.ok) return;
  forgetLastWindow(w.name);
  const undo = () => {
    const c = state.closed.find((c) => c.path === w.path);
    if (c) reopen(c.id);
    else toast(`${w.name} is not among the recently closed`, true);
  };
  toast(r.message ?? `Closed ${w.name}`, false, { label: "Undo", run: undo });
}

export async function reopen(id: string) {
  const r = await act({ type: "reopen_workspace", id }, { key: `reopen:${id}` });
  if (r.ok && r.workspace) go({ view: "workspace", name: r.workspace, window: null });
}

// ---- Overlays

export const [paletteOpen, setPaletteOpen] = createSignal(false);
export type PaletteMode = "all" | "open" | "agent" | "theme";
export const [paletteMode, setPaletteMode] = createSignal<PaletteMode>("all");
export const [helpOpen, setHelpOpen] = createSignal(false);
export const [settingsOpen, setSettingsOpen] = createSignal(false);
/** Ctrl . arms the prefix: the next key acts as a shortcut, even in a terminal or an input.
 *  The value is the chord typed so far ("" at first, "g" after g); null when not armed. */
export const [prefix, setPrefix] = createSignal<string | null>(null);
type Composer = { path: string | null; prompt?: string; chat?: boolean };
const [composer, openComposer] = createSignal<Composer | null>(null);
export { composer };
export const hasAgent = () => state.agent.installed;
/** Claude, Codex, …: for buttons and hints. */
export const agentLabel = () => state.agent.label;
export const noAgent = () => `${state.agent.name} is not installed: there is no ${state.agent.name} in PATH`;
export function setComposer(c: Composer | null) {
  if (c && !hasAgent()) return void toast(noAgent(), true);
  openComposer(c);
}
export const newChat = () => setComposer({ path: state.chat_dir, chat: true });
/** The workspaces in chat_dir, one per chat, for questions that belong to no repo. */
export const chatWorkspaces = () => state.workspaces.filter((w) => w.path === state.chat_dir);

/** Close a chat's window. Ask first only when Claude works. */
export function closeChat(ws: Workspace, w: Win) {
  const run = () => {
    const what = { window: w.id };
    const before = () => {
      const here = route();
      if (here.view === "workspace" && here.name === ws.name && here.window === w.id) go({ view: "home" });
    };
    void actHiding({ type: "close_window", window: w.id }, what, { quiet: true, before });
  };
  const stopped = stops(w);
  if (!stopped) return run();
  const a = w.agent ? store.agentsByKey().get(w.agent) : undefined;
  ask({
    title: `Close chat “${a?.title ?? w.name}”?`,
    body: "It stops in the middle of its turn. You can resume the session later from the agent list.",
    confirm: "Close",
    danger: true,
    run,
  });
}
/** next is the window to show when w is on screen; by default the one it was opened from, else the first. */
export function closeWindow(ws: Workspace, w: Win, next?: string) {
  const run = () => {
    const rest = ws.windows.filter((x) => x.id !== w.id);
    const what = { window: w.id };
    const before = () => {
      const here = route();
      if (here.view !== "workspace" || here.name !== ws.name) return;
      if (!rest.length) go({ view: "workspace", name: ws.name, window: null }, true);
      else if (here.window === w.id) go({ view: "workspace", name: ws.name, window: next ?? backTo(ws.name, w.id) ?? rest[0].id }, true);
    };
    void actHiding({ type: "close_window", window: w.id }, what, { quiet: true, before });
  };
  const stopped = stops(w);
  if (!stopped) return run();
  const a = w.agent ? store.agentsByKey().get(w.agent) : undefined;
  ask({
    title: a ? `Close agent “${a.title}”?` : `Close ${w.name}?`,
    body: a ? "It stops in the middle of its turn. You can resume the session later from the agent list." : `${stopped}. It stops.`,
    confirm: "Close",
    danger: true,
    run,
  });
}
/** Close the windows of a split tab together. Always ask first. */
export function closeWindows(ws: Workspace, wins: Win[]) {
  const running = wins.map(stops).filter((x): x is string => x !== null);
  const ids = new Set(wins.map((w) => w.id));
  ask({
    title: `Close the ${wins.length} windows in this tab?`,
    body: running.length ? `${running.join(". ")}. That stops.` : "Nothing runs in them.",
    confirm: "Close all",
    danger: running.length > 0,
    run: () => {
      const here = route();
      const next = ws.windows.find((w) => !ids.has(w.id));
      if (here.view === "workspace" && here.name === ws.name && here.window && ids.has(here.window)) go({ view: "workspace", name: ws.name, window: next?.id ?? null }, true);
      for (const w of wins) void actHiding({ type: "close_window", window: w.id }, { window: w.id }, { quiet: true });
    },
  });
}
/** Close every window and diff tab of the workspace, but keep the workspace. Always ask first. */
export function closeAllWindows(ws: Workspace) {
  const wins = ws.windows;
  const diffs = diffTabs()[ws.name] ?? [];
  const n = wins.length + diffs.length;
  if (!n) return void toast(`${ws.name} has no tabs`);
  const running = wins.map(stops).filter((x): x is string => x !== null);
  ask({
    title: `Close all ${n} tab${n === 1 ? "" : "s"} in “${ws.name}”?`,
    body: running.length ? `${running.join(". ")}. That stops.` : "The workspace stays open.",
    confirm: "Close all",
    danger: running.length > 0,
    run: () => {
      setDiffTabs(({ [ws.name]: _, ...others }) => others);
      const here = route();
      if (here.view === "workspace" && here.name === ws.name) go({ view: "workspace", name: ws.name, window: null }, true);
      forgetLastWindow(ws.name);
      for (const w of wins) void actHiding({ type: "close_window", window: w.id }, { window: w.id }, { quiet: true });
    },
  });
}
/** Prompts sent from the page that the transcript does not show yet, per agent. */
export type Sent = { id: number; text: string; at: number };
export const [sent, setSent] = createSignal<Record<string, Sent[]>>({});
let sentId = 0;
/** Same as the server, which sends one paragraph. */
export const oneLine = (t: string) => t.trim().split(/\s+/).join(" ");
export function markSent(agent: string, text: string) {
  const s = { id: ++sentId, text: oneLine(text), at: Date.now() };
  setSent((m) => ({ ...m, [agent]: [...(m[agent] ?? []), s] }));
  // A prompt the transcript never shows as typed, such as a slash command, must not wait forever.
  setTimeout(() => forgetSent(agent, [s.id]), 20_000);
  return s.id;
}
export function forgetSent(agent: string, ids: number[]) {
  setSent((m) => {
    const left = (m[agent] ?? []).filter((s) => !ids.includes(s.id));
    if (left.length === (m[agent] ?? []).length) return m;
    return { ...m, [agent]: left };
  });
}
/** Text to put in an agent's reply box, to edit before sending. */
export const [draft, setDraft] = createSignal<{ agent: string; text: string } | null>(null);
export const [confirmBox, setConfirmBox] = createSignal<{
  title: string;
  body?: string;
  /** The button's label; with an input it may depend on the text. */
  confirm: string | ((text: string) => string);
  danger?: boolean;
  /** Options to pick one of before confirming; the first is chosen at the start. */
  choices?: string[];
  /** A text field; run gets its text, and confirming needs some unless it is optional. note says what the text leads to. */
  input?: {
    placeholder: string;
    optional?: boolean;
    note?: (text: string) => string;
    /** Values to pick instead of typing, for the text so far. Picking one confirms it. */
    suggest?: (text: string) => { value: string; label: string; detail?: string }[];
  };
  /** With an input, the first argument is its text and the second the choice. */
  run: (value?: string, choice?: string) => void;
} | null>(null);
/** The schedule form: a new schedule's draft has no id. With skill, the task is that skill and its arguments. */
export const [scheduleForm, setScheduleForm] = createSignal<{ draft: ScheduleDraft; skill?: { command: string; hint: string } } | null>(null);
/** A dialog or overlay has the keyboard: the views' single-key shortcuts must not act behind it. */
export const modalOpen = () => !!(paletteOpen() || composer() || confirmBox() || diffView() || helpOpen() || settingsOpen() || scheduleForm());
/** Chat or terminal for each agent window you switched; the others follow agentView. */
export const [modes, setModes] = createSignal<Record<string, "chat" | "terminal">>({});
export const viewOf = (window: string): "chat" | "terminal" => {
  const v = agentView();
  return modes()[window] ?? (v === "last" ? lastAgentView() : v);
};

/** agent is the Claude to ask about the diff, when it came from one; else the workspace's Claude. */
/** A preview tab is replaced by the next preview opened in its workspace, until you pin it. */
/** stage limits an uncommitted diff to one side of the index; without it the diff is against HEAD. */
/** kind "file" shows the file as it is in the checkout instead of a diff; kind "session" shows an earlier Claude session. */
/** kind "pipeline" shows a local pipeline, and "run" the form that starts one. */
/** kind "gitlab" is a tab of the GitLab view: item is the to-do, MR or issue, part one view of an MR, or unset for all of it. */
/** after is the tab it follows in the tab row: a window or diff id, null for first, unset for last. */
export type DiffTarget = { workspace: string; path: string; file: string | null; title: string; commit?: Commit; agent?: string; preview?: boolean; stage?: "staged" | "unstaged"; kind?: "file" | "session" | "pipeline" | "run" | "gitlab"; session?: string; pipeline?: number; item?: string; part?: MrPart; after?: string | null };
export type MrPart = "overview" | "commits" | "changes" | "pipeline" | "chat";

/** The tabs of the GitLab view are kept like a workspace's diff tabs, under a name no workspace has. */
export const GITLAB_HOST = "@gitlab";
const isHost = (host: string) => host === GITLAB_HOST || state.workspaces.some((w) => w.name === host);
/** Show a tab of a workspace or of the GitLab view. */
export function goTab(host: string, id: string | null, replace = false) {
  if (host === GITLAB_HOST) go({ view: "gitlab", key: id }, replace);
  else go({ view: "workspace", name: host, window: id }, replace);
}
/** The host and tab the URL shows. */
function shownTab(): { host: string; id: string | null } | null {
  const r = route();
  if (r.view === "workspace") return { host: r.name, id: r.window };
  if (r.view === "gitlab") return { host: GITLAB_HOST, id: r.key };
  return null;
}
/** A diff for an agent without a workspace: it opens over everything. */
export const [diffView, setDiffView] = createSignal<DiffTarget | null>(null);

/** A diff tab's window id in the URL. tmux window ids start with @, so it never clashes. */
/** A file tab is diff:file:<path>; "file" is never a commit or a stage. */
export const diffId = (d: DiffTarget) => (d.kind === "gitlab" ? `diff:gl:${d.part ?? "item"}:${d.item}` : d.kind === "run" ? "diff:ci:run" : d.kind === "pipeline" ? `diff:ci:${d.pipeline}` : d.kind === "session" ? `diff:session:${d.session}` : d.kind === "file" ? `diff:file:${d.file}` : `diff:${d.commit?.sha ?? d.stage ?? "HEAD"}${d.file ? ":" + d.file : ""}`);
export function isDiff(window: string | null) {
  return !!window?.startsWith("diff:");
}
/** The diff tabs of each workspace. */
export const [diffTabs, setDiffTabs] = createSignal<Record<string, DiffTarget[]>>(
  (() => {
    try {
      const t: Record<string, DiffTarget | DiffTarget[]> = JSON.parse(readStored("diff-tabs") ?? "{}");
      // Older versions kept one diff per workspace.
      return Object.fromEntries(Object.entries(t).map(([k, v]) => [k, Array.isArray(v) ? v : [v]]));
    } catch {
      return {};
    }
  })(),
);
createRoot(() => createEffect(() => writeStored("diff-tabs", JSON.stringify(diffTabs()))));

export function openDiff(d: DiffTarget, preview = false, show = true) {
  if (!isHost(d.workspace)) return setDiffView(d);
  const id = diffId(d);
  setDiffTabs((t) => {
    const list = t[d.workspace] ?? [];
    const at = list.findIndex((x) => diffId(x) === id);
    if (at >= 0) return { ...t, [d.workspace]: list.map((x, i) => (i === at ? { ...d, preview: (preview && x.preview) || undefined, after: x.after } : x)) };
    const tab = { ...d, preview: preview || undefined };
    const old = preview ? list.findIndex((x) => x.preview) : -1;
    return { ...t, [d.workspace]: old < 0 ? [...list, tab] : list.map((x, i) => (i === old ? { ...tab, after: x.after } : x)) };
  });
  if (show) goTab(d.workspace, id);
}

export function pinDiff(workspace: string, id: string) {
  setDiffTabs((t) => {
    const list = t[workspace] ?? [];
    if (!list.some((x) => x.preview && diffId(x) === id)) return t;
    return { ...t, [workspace]: list.map((x) => (diffId(x) === id ? { ...x, preview: undefined } : x)) };
  });
}

/** Set where diff tabs sit in the tab row, by id. */
export function placeDiffs(workspace: string, after: Record<string, string | null>) {
  setDiffTabs((t) => {
    const list = t[workspace] ?? [];
    if (list.every((x) => !(diffId(x) in after) || x.after === after[diffId(x)])) return t;
    return { ...t, [workspace]: list.map((x) => (diffId(x) in after ? { ...x, after: after[diffId(x)] } : x)) };
  });
}

export function diffLabel(d: DiffTarget) {
  const name = d.file ? d.file.replace(/\/$/, "").split("/").pop()! : null;
  if (d.kind === "session" || d.kind === "run" || d.kind === "gitlab") return d.title;
  if (d.kind === "pipeline") return `Pipeline #${d.pipeline}`;
  if (d.kind === "file") return name ?? d.title;
  if (d.commit) return name ? `${name} @ ${d.commit.short}` : d.commit.short;
  if (d.stage === "staged") return `${name ?? "All changes"} (staged)`;
  return name ?? "All changes";
}

/** The diff tab and file each editor window was opened from, to go back to when the window closes. */
type From = { diff: string; file: string; ts: number };
const [openedFrom, setOpenedFrom] = createSignal<Record<string, From>>(
  (() => {
    try {
      return JSON.parse(readStored("opened-from") ?? "{}");
    } catch {
      return {};
    }
  })(),
);
createRoot(() => {
  createEffect(() => writeStored("opened-from", JSON.stringify(openedFrom())));
  // tmux reuses window ids after a restart, so a closed window's entry must go. A new window is not listed
  // at once: give it time first.
  createEffect(() => {
    if (!loaded()) return;
    const live = new Set(state.workspaces.flatMap((w) => w.windows.map((x) => x.id)));
    const old = Date.now() - 30_000;
    const all = untrack(openedFrom);
    const keep = Object.entries(all).filter(([w, f]) => live.has(w) || f.ts > old);
    if (keep.length < Object.keys(all).length) setOpenedFrom(Object.fromEntries(keep));
  });
});
export const returnTo = (window: string, diff: string, file: string) => setOpenedFrom((m) => ({ ...m, [window]: { diff, file, ts: Date.now() } }));
/** The diff tab that window was opened from, while that tab is still open. */
export function backTo(workspace: string, window: string | null | undefined): string | undefined {
  const id = window ? openedFrom()[window]?.diff : undefined;
  return id && diffTabs()[workspace]?.some((d) => diffId(d) === id) ? id : undefined;
}
/** The open windows of workspace that edit file from the diff tab diff. */
export function editorsOf(workspace: string, diff: string, file: string): Win[] {
  const from = openedFrom();
  const ws = state.workspaces.find((w) => w.name === workspace);
  return ws?.windows.filter((x) => from[x.id]?.diff === diff && from[x.id]?.file === file) ?? [];
}

/** Close a diff tab. Closing the one shown shows the diff next to it, else the window you came from. */
export function closeDiff(workspace: string, id: string) {
  const list = diffTabs()[workspace] ?? [];
  const at = list.findIndex((x) => diffId(x) === id);
  if (at < 0) return;
  const rest = list.filter((_, i) => i !== at);
  setDiffTabs(({ [workspace]: _, ...others }) => (rest.length ? { ...others, [workspace]: rest } : others));
  const r = shownTab();
  if (r?.host !== workspace || r.id !== id) return;
  const next = rest[Math.min(at, rest.length - 1)];
  goTab(workspace, next ? diffId(next) : workspace === GITLAB_HOST ? null : (lastWindow(workspace) ?? null), true);
}

export function openPalette(mode: PaletteMode = "all") {
  setPaletteMode(mode);
  setPaletteOpen(true);
}

export function ask(c: NonNullable<ReturnType<typeof confirmBox>>) {
  setConfirmBox(c);
}

/** The clipboard API needs a secure page; the page is often plain http on the LAN. */
/** Put text on the clipboard; plain http, such as the hub on a LAN, has no navigator.clipboard. */
export async function writeClipboard(text: string) {
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
  const focused = document.activeElement as HTMLElement | null;
  const t = document.createElement("textarea");
  t.value = text;
  t.style.position = "fixed";
  t.style.opacity = "0";
  document.body.append(t);
  t.select();
  const ok = document.execCommand("copy");
  t.remove();
  focused?.focus();
  if (!ok) throw new Error("copy failed");
}

export async function copy(text: string, what: string) {
  try {
    await writeClipboard(text);
    toast(`Copied ${what}`);
  } catch {
    toast(`Could not copy ${what}`, true);
  }
}
