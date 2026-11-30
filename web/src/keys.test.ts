import { test } from "node:test";
import assert from "node:assert/strict";
import { keyParts, keyText } from "./keys.ts";

test("writes the keys out by name", () => {
  assert.equal(keyText("Mod k", "words", true), "Cmd+K");
  assert.equal(keyText("Mod k", "words", false), "Ctrl+K");
  assert.equal(keyText("Ctrl Shift k", "words", true), "Ctrl+Shift+K");
  assert.equal(keyText("Mod Enter", "symbols", true), "⌘↵");
  assert.equal(keyText("Mod Enter", "symbols", false), "Ctrl+↵");
});

test("reads a capital letter as Shift and the letter", () => {
  assert.equal(keyText("C", "words", false), "Shift+C");
  assert.deepEqual(keyParts("O", "symbols", true), [{ key: "⇧" }, { key: "O" }]);
});

test("keeps separators between keys, but not a lone one", () => {
  assert.equal(keyText("j / k", "words", false), "J / K");
  assert.equal(keyText("Click , Shift Click", "words", false), "Click, Shift+Click");
  assert.deepEqual(keyParts("/", "words", false), [{ key: "/" }]);
  assert.deepEqual(keyParts(",", "words", false), [{ key: "," }]);
});
