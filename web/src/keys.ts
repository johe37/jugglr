// Shortcuts are written with these names: "Mod k", "Ctrl Shift k", "Alt 1–9", "Enter".
// Mod is Command on a Mac and Control elsewhere; Ctrl is the Control key on every platform.
const names = (mac: boolean): Record<string, [symbol: string, word: string]> => ({
  mod: mac ? ["⌘", "Cmd"] : ["Ctrl", "Ctrl"],
  ctrl: mac ? ["⌃", "Ctrl"] : ["Ctrl", "Ctrl"],
  shift: ["⇧", "Shift"],
  "⇧": ["⇧", "Shift"],
  alt: mac ? ["⌥", "Option"] : ["Alt", "Alt"],
  enter: ["↵", "Enter"],
  "↵": ["↵", "Enter"],
  esc: ["Esc", "Esc"],
});
const SEPARATORS = new Set(["/", ",", "or"]);

export type KeyPart = { key: string } | { text: string };

/** The keys of a shortcut as they show. A capital letter is Shift and the letter; a lone "/" or "," is a key. */
export function keyParts(combo: string, labels: "words" | "symbols", mac: boolean): KeyPart[] {
  const known = names(mac);
  const name = (k: string) => {
    const n = known[k.toLowerCase()];
    return n ? n[labels === "symbols" ? 0 : 1] : /^[a-z]$/i.test(k) ? k.toUpperCase() : k;
  };
  const keys = combo.split(" ").filter(Boolean);
  return keys.flatMap((k): KeyPart[] => {
    if (SEPARATORS.has(k) && keys.length > 1) return [{ text: k }];
    if (/^[A-Z]$/.test(k)) return [{ key: name("shift") }, { key: k }];
    return [{ key: name(k) }];
  });
}

/** A shortcut as plain text, for titles and hints: "Ctrl+K", or "⌘K" with symbols on a Mac. */
export function keyText(combo: string, labels: "words" | "symbols", mac: boolean): string {
  const glue = labels === "symbols" && mac ? "" : "+";
  const out: string[] = [];
  let run: string[] = [];
  for (const p of keyParts(combo, labels, mac)) {
    if ("key" in p) run.push(p.key);
    else {
      out.push(run.join(glue), p.text === "," ? ", " : ` ${p.text} `);
      run = [];
    }
  }
  out.push(run.join(glue));
  return out.join("");
}
