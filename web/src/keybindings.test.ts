import { test } from "node:test";
import assert from "node:assert/strict";
import { eventCombos, normalize, parseKeys, keyCaps, stripComments } from "./keybindings.ts";

const ev = (key: string, code: string, mods: { meta?: boolean; ctrl?: boolean; alt?: boolean; shift?: boolean } = {}) => ({
  key, code, metaKey: !!mods.meta, ctrlKey: !!mods.ctrl, altKey: !!mods.alt, shiftKey: !!mods.shift,
});

test("normalizes names, aliases and modifier order", () => {
  assert.equal(normalize("Shift+Cmd+]"), "cmd+shift+]");
  assert.equal(normalize("option+command+Left"), "cmd+alt+left");
  assert.equal(normalize("cmd++"), "cmd+=");
  assert.equal(normalize("cmd+plus"), "cmd+=");
  assert.equal(normalize("ctrl+Tab"), "ctrl+tab");
  assert.equal(normalize("cmd+cmd+k"), null);
  assert.equal(normalize("hyper+k"), null);
  assert.equal(normalize("cmd+shift"), null);
});

test("matches a key by its place and by what it types", () => {
  // Swedish layout: ⌥ 9 types ], but the key in the place of ] still matches cmd+shift+].
  assert.deepEqual(eventCombos(ev("å", "BracketLeft", { meta: true, shift: true })), ["cmd+shift+å", "cmd+shift+["]);
  assert.deepEqual(eventCombos(ev("K", "KeyK", { meta: true, shift: true })), ["cmd+shift+k"]);
  assert.deepEqual(eventCombos(ev("Tab", "Tab", { ctrl: true })), ["ctrl+tab"]);
  assert.deepEqual(eventCombos(ev("ArrowLeft", "ArrowLeft", { meta: true, alt: true, shift: true })), ["cmd+alt+shift+left"]);
  assert.deepEqual(eventCombos(ev("+", "Equal", { meta: true, shift: true })), ["cmd+shift+="]);
  assert.deepEqual(eventCombos(ev("1", "Digit1", { meta: true })), ["cmd+1"]);
  // Swedish layout: + and - sit where US has - and /.
  assert.deepEqual(eventCombos(ev("+", "Minus", { meta: true })), ["cmd+=", "cmd+-"]);
  assert.deepEqual(eventCombos(ev("-", "Slash", { meta: true })), ["cmd+-", "cmd+/"]);
});

test("strips comments and trailing commas, not inside strings", () => {
  assert.equal(stripComments('{\n  // a\n  "cmd+/": "help", /* b */\n}'), '{\n  \n  "cmd+/": "help", \n}'.replace(/,(\s*})/, "$1"));
  assert.deepEqual(JSON.parse(stripComments('{"a//b": "x/*y*/", "c": "\\"//"}')), { "a//b": "x/*y*/", c: '"//' });
});

test("user keys add to the defaults, and null removes one", () => {
  const defaults = { "cmd+t": "window.new.terminal", "cmd+w": "window.close" };
  const known = (c: string) => ["window.new.terminal", "window.close", "help"].includes(c);
  const { keys, errors } = parseKeys('{\n  "Cmd+Shift+T": "window.new.terminal",\n  "cmd+w": null, // too easy to hit\n  "cmd+h": "nope",\n  "bad+x": "help",\n}', defaults, known);
  assert.deepEqual(Object.fromEntries(keys), { "cmd+t": "window.new.terminal", "cmd+shift+t": "window.new.terminal" });
  assert.deepEqual(errors, ["Unknown command “nope” for cmd+h", "Unknown key “bad+x”"]);
  assert.match(parseKeys("{", defaults, known).errors[0], /not valid JSON/);
  assert.deepEqual(parseKeys("", defaults, known), { keys: new Map(Object.entries(defaults)), errors: [] });
});

test("splits a key into the names the key caps show", () => {
  assert.deepEqual(keyCaps("cmd+shift+]"), ["Mod", "Shift", "]"]);
  assert.deepEqual(keyCaps("ctrl+tab"), ["Ctrl", "⇥"]);
  assert.deepEqual(keyCaps("cmd+/"), ["Mod", "/"]);
});
