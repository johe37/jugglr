import { createSignal } from "solid-js";
import type { ActionResult } from "./api";

// The store imports this module, so it hands over the hub's side here instead of an import back.
let hub: { web: () => Record<string, unknown> | undefined; save: (key: string, value: unknown) => Promise<ActionResult> } = {
  web: () => undefined,
  save: async () => ({ ok: false }),
};
export function connectSettings(h: typeof hub) {
  hub = h;
}

function readLocal(key: string): unknown {
  try {
    const raw = localStorage.getItem(`setting:${key}`);
    return raw === null ? null : JSON.parse(raw);
  } catch {
    return null; /* storage can be blocked */
  }
}

function writeLocal(key: string, v: unknown) {
  try {
    if (v === null) localStorage.removeItem(`setting:${key}`);
    else localStorage.setItem(`setting:${key}`, JSON.stringify(v));
  } catch {
    /* ignore */
  }
}

/** A choice kept in this browser only, not a setting. */
function local<T extends string>(key: string, fallback: T, valid: (v: unknown) => boolean) {
  const v = readLocal(key);
  const [get, set] = createSignal<T>(typeof v === "string" && valid(v) ? (v as T) : fallback);
  return [get, (v: T) => (set(() => v), writeLocal(key, v))] as const;
}

/** Where a change in the settings goes: config.toml for every browser, or this browser only. */
export type Scope = "all" | "browser";
export const [saveScope, setSaveScope] = local<Scope>("save-scope", "all", (v) => v === "all" || v === "browser");

export type Source = "browser" | "config" | "default";
export interface SettingMeta {
  source: () => Source;
  /** Drop this browser's value, so the setting follows config.toml again. */
  useShared: () => void;
}

interface Registered {
  configKey: string;
  valid: (v: unknown) => boolean;
  hint: string;
  settle: () => void;
}
const registry: Registered[] = [];

/** Settings live in config.toml's [web] table, for every browser. A value saved in this browser wins over it. */
function setting<T extends string | number | boolean>(key: string, configKey: string, fallback: T, valid: (v: unknown) => boolean = () => true, hint = `a ${typeof fallback}`) {
  const ok = (v: unknown): v is T => typeof v === typeof fallback && valid(v);
  const saved = readLocal(key);
  const [browser, setBrowser] = createSignal<T | null>(ok(saved) ? saved : null);
  /** A value sent to the hub, shown until the hub's state has it. */
  const [pending, setPending] = createSignal<T | null>(null);
  const shared = (): T | null => {
    const v = hub.web()?.[configKey];
    return ok(v) ? v : null;
  };
  const get = (): T => browser() ?? pending() ?? shared() ?? fallback;
  const put = (v: T) => {
    if (saveScope() === "browser") {
      setBrowser(() => v);
      writeLocal(key, v);
      return;
    }
    setBrowser(null);
    writeLocal(key, null);
    setPending(() => v);
    void hub.save(configKey, v === fallback ? null : v).then((r) => r.ok || setPending(null));
  };
  const meta: SettingMeta = {
    source: () => (browser() !== null ? "browser" : pending() !== null || shared() !== null ? "config" : "default"),
    useShared: () => {
      setBrowser(null);
      writeLocal(key, null);
    },
  };
  registry.push({ configKey, valid: ok, hint, settle: () => setPending(null) });
  return [get, put, meta] as const;
}

/** The hub sent new settings: they replace the values sent to it. */
export function settingsArrived() {
  for (const s of registry) s.settle();
}

/** Values in config.toml's [web] table that the web app cannot use. */
export function settingProblems(): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(hub.web() ?? {})) {
    const s = registry.find((r) => r.configKey === k);
    if (!s) out.push(`Unknown key ${k} in [web] of config.toml. Use one of: ${registry.map((r) => r.configKey).join(", ")}`);
    else if (!s.valid(v)) out.push(`Ignoring ${k} = ${JSON.stringify(v)} in [web] of config.toml: use ${s.hint}`);
  }
  return out;
}

const oneOf = (...xs: string[]) => (v: unknown) => xs.includes(v as string);
const quoted = (...xs: (string | number)[]) => `one of ${xs.map((x) => JSON.stringify(x)).join(", ")}`;

export type TabsMode = "both" | "tabs" | "tree";
export const [tabsMode, setTabsMode, tabsModeMeta] = setting<TabsMode>("tabs-mode", "tabs_mode", "both", oneOf("both", "tabs", "tree"), quoted("both", "tabs", "tree"));

export type AgentView = "terminal" | "chat" | "last";
export const [agentView, setAgentView, agentViewMeta] = setting<AgentView>("agent-view", "agent_view", "terminal", oneOf("terminal", "chat", "last"), quoted("terminal", "chat", "last"));
/** The view picked last, for agentView "last". */
export const [lastAgentView, setLastAgentView] = local<"terminal" | "chat">("last-agent-view", "terminal", oneOf("terminal", "chat"));

export const [notifyWaiting, setNotifyWaiting, notifyWaitingMeta] = setting<boolean>("notify-waiting", "notify_waiting", true);
export const [notifyFinished, setNotifyFinished, notifyFinishedMeta] = setting<boolean>("notify-finished", "notify_finished", true);
export const [notifySound, setNotifySound, notifySoundMeta] = setting<boolean>("notify-sound", "notify_sound", true);
export const [notifyInFocus, setNotifyInFocus, notifyInFocusMeta] = setting<boolean>("notify-in-focus", "notify_in_focus", false);

export const TERM_SIZES = [11, 12, 13, 14, 15, 16, 18];
export const [termFontSize, setTermFontSize, termFontSizeMeta] = setting<number>("term-font-size", "term_font_size", 13, (v) => TERM_SIZES.includes(v as number), quoted(...TERM_SIZES));

export const [showFiveHour, setShowFiveHour, showFiveHourMeta] = setting<boolean>("show-five-hour", "show_five_hour", true);
export const [showWeekly, setShowWeekly, showWeeklyMeta] = setting<boolean>("show-weekly", "show_weekly", true);
export const [showTokens, setShowTokens, showTokensMeta] = setting<boolean>("show-tokens", "show_tokens", true);

/** How shortcut keys show: names like Cmd and Shift, or symbols like ⌘ and ⇧. */
export type KeyLabels = "words" | "symbols";
export const [keyLabels, setKeyLabels, keyLabelsMeta] = setting<KeyLabels>("key-labels", "key_labels", "words", oneOf("words", "symbols"), quoted("words", "symbols"));

/** Empty uses the theme's own accent. */
export const [accentColor, setAccentColor, accentColorMeta] = setting<string>(
  "accent-color",
  "accent_color",
  "",
  (v) => v === "" || /^#[0-9a-f]{6}$/i.test(v as string),
  'a color like "#e07b53"',
);

/** Review work, not settings: Claude's findings and the files marked as viewed per MR. */
const KEPT_ON_RESET = ["findings:", "mr-viewed:"];

export function resetBrowserSettings() {
  try {
    for (const key of Object.keys(localStorage)) if (!KEPT_ON_RESET.some((p) => key.startsWith(p))) localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
  location.reload();
}
