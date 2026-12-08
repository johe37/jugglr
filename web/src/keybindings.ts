/** Key names for the desktop keymap, and keybindings.json. No imports, so node can test it. */

const MOD_ORDER = ["cmd", "ctrl", "alt", "shift"] as const;
const MOD_NAMES: Record<string, (typeof MOD_ORDER)[number]> = {
  cmd: "cmd", command: "cmd", meta: "cmd", super: "cmd", "⌘": "cmd",
  ctrl: "ctrl", control: "ctrl", "⌃": "ctrl",
  alt: "alt", opt: "alt", option: "alt", "⌥": "alt",
  shift: "shift", "⇧": "shift",
};
const KEY_NAMES: Record<string, string> = {
  plus: "=", "+": "=", minus: "-", return: "enter", esc: "escape", spacebar: "space",
  arrowleft: "left", arrowright: "right", arrowup: "up", arrowdown: "down",
  "←": "left", "→": "right", "↑": "up", "↓": "down", "↵": "enter", "⌫": "backspace",
};

/** "Cmd+Shift+]" → "cmd+shift+]". Null when it names no key or a modifier twice. */
export function normalize(binding: string): string | null {
  const parts = binding.trim().toLowerCase().split(/\+(?!$)/);
  const key = parts.pop();
  if (!key) return null;
  const mods = new Set<string>();
  for (const p of parts) {
    const m = MOD_NAMES[p.trim()];
    if (!m || mods.has(m)) return null;
    mods.add(m);
  }
  const k = KEY_NAMES[key.trim()] ?? key.trim();
  if (!k || MOD_NAMES[k]) return null;
  return [...MOD_ORDER.filter((m) => mods.has(m)), k].join("+");
}

const CODE_KEYS: Record<string, string> = {
  BracketLeft: "[", BracketRight: "]", Backslash: "\\", Slash: "/", Comma: ",", Period: ".",
  Semicolon: ";", Quote: "'", Backquote: "`", Minus: "-", Equal: "=", Enter: "enter", NumpadEnter: "enter",
  Tab: "tab", Escape: "escape", Space: "space", Backspace: "backspace", Delete: "delete",
  ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down",
};

/**
 * The names a key event can match: first by the character it types, then by where the key sits
 * on a US keyboard, so ⌘ ⇧ ] works on layouts that type ] with Option. The character goes first:
 * on a Swedish keyboard the + key sits where US has -.
 */
export function eventCombos(e: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">): string[] {
  const mods = [e.metaKey && "cmd", e.ctrlKey && "ctrl", e.altKey && "alt", e.shiftKey && "shift"].filter(Boolean).join("+");
  const names = new Set<string>();
  const code = /^Key([A-Z])$/.exec(e.code)?.[1]?.toLowerCase() ?? /^(?:Digit|Numpad)(\d)$/.exec(e.code)?.[1] ?? /^F\d+$/.exec(e.code)?.[0].toLowerCase() ?? CODE_KEYS[e.code];
  const key = e.key === " " ? "space" : e.key.toLowerCase();
  names.add(KEY_NAMES[key] ?? key);
  if (code) names.add(code);
  return [...names].map((k) => (mods ? `${mods}+${k}` : k));
}

/** Drops // and /* *\/ comments and trailing commas outside strings. */
export function stripComments(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      const start = i;
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === "\\") i++;
      out += text.slice(start, i + 1);
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2);
      if (i < 0) break;
      i++;
    } else out += c;
  }
  return out.replace(/,(\s*[}\]])/g, "$1");
}

/** keybindings.json: an object of key → command, null to remove a default. Comments are allowed. */
export function parseKeys(text: string, defaults: Record<string, string>, known: (command: string) => boolean): { keys: Map<string, string>; errors: string[] } {
  const keys = new Map(Object.entries(defaults));
  const errors: string[] = [];
  if (!text.trim()) return { keys, errors };
  let user: unknown;
  try {
    user = JSON.parse(stripComments(text));
  } catch (e) {
    return { keys, errors: [`keybindings.json is not valid JSON: ${(e as Error).message}`] };
  }
  if (!user || typeof user !== "object" || Array.isArray(user)) return { keys, errors: ["keybindings.json must hold one object of key → command"] };
  for (const [binding, command] of Object.entries(user)) {
    const k = normalize(binding);
    if (!k) errors.push(`Unknown key “${binding}”`);
    else if (command === null || command === "") keys.delete(k);
    else if (typeof command === "string" && known(command)) keys.set(k, command);
    else errors.push(`Unknown command “${String(command)}” for ${binding}`);
  }
  return { keys, errors };
}

const NAMES: Record<string, string> = { cmd: "Mod", ctrl: "Ctrl", alt: "Alt", shift: "Shift", enter: "Enter", escape: "Esc", left: "←", right: "→", up: "↑", down: "↓", backspace: "⌫", tab: "⇥" };
/** A key as the single keys of keys.ts, one per cap: "cmd+shift+]" is Mod, Shift, ]. */
export const keyCaps = (k: string) => k.split("+").map((p) => NAMES[p] ?? p);
