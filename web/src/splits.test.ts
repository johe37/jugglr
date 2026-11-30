import { test } from "node:test";
import assert from "node:assert/strict";
import { edgeAt, insert, layout, leaves, move, neighbor, normalize, remove, rotate, setSizes, type Node } from "./splits.ts";

const L = (leaf: string): Node => ({ leaf });
const row = (...children: Node[]): Node => ({ dir: "row", sizes: children.map(() => 1 / children.length), children });
const col = (...children: Node[]): Node => ({ dir: "col", sizes: children.map(() => 1 / children.length), children });
/** The tree as text: row(a,col(b,c)). */
const show = (n: Node | null): string => (!n ? "-" : "leaf" in n ? n.leaf : `${n.dir}(${n.children.map(show).join(",")})`);

test("insert beside a lone leaf makes a group in the edge's direction", () => {
  assert.equal(show(insert(L("a"), "a", "b", "right")), "row(a,b)");
  assert.equal(show(insert(L("a"), "a", "b", "left")), "row(b,a)");
  assert.equal(show(insert(L("a"), "a", "b", "bottom")), "col(a,b)");
  assert.equal(show(insert(L("a"), "a", "b", "top")), "col(b,a)");
});

test("insert in a group of the same direction splits the target's share", () => {
  const t = insert({ dir: "row", sizes: [0.6, 0.4], children: [L("a"), L("b")] }, "a", "c", "right");
  assert.equal(show(t), "row(a,c,b)");
  assert.deepEqual((t as { sizes: number[] }).sizes, [0.3, 0.3, 0.4]);
});

test("insert across the group's direction nests a new group", () => {
  assert.equal(show(insert(row(L("a"), L("b")), "b", "c", "bottom")), "row(a,col(b,c))");
});

test("insert refuses a full tree, a missing target and a leaf that is there already", () => {
  const full = row(L("a"), L("b"), L("c"), L("d"));
  assert.equal(insert(full, "a", "e", "right"), full);
  const t = row(L("a"), L("b"));
  assert.equal(insert(t, "x", "c", "right"), t);
  assert.equal(insert(t, "a", "b", "right"), t);
});

test("remove gives the space to the rest and lifts a group of one", () => {
  assert.equal(show(remove(row(L("a"), col(L("b"), L("c"))), "b")), "row(a,c)");
  assert.equal(show(remove(row(L("a"), L("b")), "a")), "b");
  assert.equal(remove(L("a"), "a"), null);
  const t = remove({ dir: "row", sizes: [0.5, 0.25, 0.25], children: [L("a"), L("b"), L("c")] }, "a");
  assert.deepEqual((t as { sizes: number[] }).sizes, [0.5, 0.5]);
});

test("normalize drops closed windows and merges nested groups of the same direction", () => {
  const t: Node = { dir: "row", sizes: [0.5, 0.5], children: [L("a"), { dir: "row", sizes: [0.5, 0.5], children: [L("b"), L("c")] }] };
  const n = normalize(t)!;
  assert.equal(show(n), "row(a,b,c)");
  assert.deepEqual((n as { sizes: number[] }).sizes, [0.5, 0.25, 0.25]);
  assert.equal(show(normalize(row(L("a"), col(L("b"), L("c"))), (id) => id !== "c")), "row(a,b)");
  assert.equal(normalize(row(L("a"), L("b")), () => false), null);
  assert.equal(show(normalize(col(row(L("a"))))), "a");
});

test("move takes a leaf to another edge, which turns a row into a column", () => {
  assert.equal(show(move(row(L("a"), L("b")), "b", "a", "bottom")), "col(a,b)");
  assert.equal(show(move(row(L("a"), L("b"), L("c")), "a", "c", "right")), "row(b,c,a)");
  assert.equal(show(move(row(L("a"), col(L("b"), L("c"))), "c", "a", "top")), "row(col(c,a),b)");
  const t = row(L("a"), L("b"));
  assert.equal(move(t, "a", "a", "left"), t);
});

test("rotate turns the group that holds the leaf", () => {
  assert.equal(show(rotate(row(L("a"), L("b")))), "col(a,b)");
  assert.equal(show(rotate(row(L("a"), col(L("b"), L("c"))), "b")), "row(a,b,c)");
  assert.equal(show(rotate(row(L("a"), col(L("b"), L("c"))), "a")), "col(a,b,c)");
  assert.equal(show(rotate(L("a"))), "a");
});

test("setSizes changes one group's sizes", () => {
  const t = setSizes(row(L("a"), col(L("b"), L("c"))), [1], [3, 1]);
  assert.deepEqual(((t as { children: Node[] }).children[1] as { sizes: number[] }).sizes, [0.75, 0.25]);
  const same = row(L("a"), L("b"));
  assert.equal(setSizes(same, [], [1]), same);
});

test("layout places panes and the lines between them", () => {
  const { panes, dividers } = layout({ dir: "row", sizes: [0.5, 0.5], children: [L("a"), { dir: "col", sizes: [0.25, 0.75], children: [L("b"), L("c")] }] });
  assert.deepEqual(panes, [
    { id: "a", x: 0, y: 0, w: 0.5, h: 1 },
    { id: "b", x: 0.5, y: 0, w: 0.5, h: 0.25 },
    { id: "c", x: 0.5, y: 0.25, w: 0.5, h: 0.75 },
  ]);
  assert.deepEqual(
    dividers.map((d) => [d.path.join("."), d.index, d.dir, d.at]),
    [
      ["", 0, "row", 0.5],
      ["1", 0, "col", 0.25],
    ],
  );
});

test("neighbor finds the pane across from the middle", () => {
  // a | b
  //   | c
  const t = row(L("a"), col(L("b"), L("c")));
  assert.equal(neighbor(t, "a", "right"), "b");
  assert.equal(neighbor(t, "c", "left"), "a");
  assert.equal(neighbor(t, "b", "down"), "c");
  assert.equal(neighbor(t, "c", "up"), "b");
  assert.equal(neighbor(t, "a", "left"), null);
  assert.equal(neighbor(t, "b", "up"), null);
  // a sits across from the middle of d, so it wins over b.
  const wide = col({ dir: "row", sizes: [0.7, 0.3], children: [L("a"), L("b")] }, L("d"));
  assert.equal(neighbor(wide, "d", "up"), "a");
});

test("edgeAt picks the nearest edge by the diagonals", () => {
  assert.equal(edgeAt(0.1, 0.5), "left");
  assert.equal(edgeAt(0.9, 0.4), "right");
  assert.equal(edgeAt(0.5, 0.1), "top");
  assert.equal(edgeAt(0.4, 0.95), "bottom");
});

test("leaves lists the windows in reading order", () => {
  assert.deepEqual(leaves(row(col(L("a"), L("b")), L("c"))), ["a", "b", "c"]);
});
