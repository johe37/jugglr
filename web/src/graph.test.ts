import { test } from "node:test";
import assert from "node:assert/strict";
import { graph, type GraphRow } from "./graph.ts";

const c = (sha: string, ...parents: string[]) => ({ sha, parents });
const cols = (rows: GraphRow[]) => rows.map((r) => r.col);
const edges = (lines: { from: number; to: number }[]) => lines.map((l) => `${l.from}>${l.to}`).sort();

test("a linear history stays in the first lane", () => {
  const { rows, state } = graph([c("c", "b"), c("b", "a"), c("a")]);
  assert.deepEqual(cols(rows), [0, 0, 0]);
  assert.deepEqual(rows.map((r) => [r.lanesIn, r.lanesOut]), [[0, 1], [1, 1], [1, 0]]);
  assert.deepEqual(edges(rows[0].into), []);
  assert.deepEqual(edges(rows[1].into), ["0>0"]);
  assert.deepEqual(edges(rows[2].out), []);
  assert.ok(rows.every((r) => r.color === 0 && !r.through.length));
  assert.deepEqual(state.lanes, []);
});

test("a merge opens a lane for its second parent and closes it at the fork", () => {
  // m merges f into the line m - b - a; f was made from a.
  const { rows } = graph([c("m", "b", "f"), c("f", "a"), c("b", "a"), c("a")]);
  assert.deepEqual(cols(rows), [0, 1, 0, 0]);
  assert.deepEqual(edges(rows[0].out), ["0>0", "0>1"]);
  assert.notEqual(rows[1].color, 0, "the merged branch gets its own color");
  assert.deepEqual(edges(rows[1].through), ["0>0"]);
  assert.deepEqual(edges(rows[2].through), ["1>1"]);
  assert.deepEqual(edges(rows[3].into), ["0>0", "1>0"], "both lanes end at the fork");
  assert.equal(rows[3].lanesIn, 2);
  assert.equal(rows[3].color, 0);
});

test("two parallel branches keep apart lanes and colors", () => {
  // Two branches off a, both merged at m.
  const { rows } = graph([c("m", "x2", "y2"), c("y2", "y1"), c("x2", "x1"), c("y1", "a"), c("x1", "a"), c("a")]);
  assert.deepEqual(cols(rows), [0, 1, 0, 1, 0, 0]);
  assert.ok(rows.slice(1, 5).every((r) => r.lanesIn === 2 && r.lanesOut === 2));
  assert.deepEqual(new Set(rows.map((r) => r.color)).size, 2);
  assert.equal(rows[1].color, rows[3].color);
  assert.equal(rows[2].color, 0);
});

test("lanes open at the end of a page go on in the next", () => {
  const all = [c("m", "b", "f"), c("f", "a"), c("b", "a"), c("a")];
  const whole = graph(all).rows;
  const first = graph(all.slice(0, 2));
  assert.equal(first.state.lanes.length, 2);
  const second = graph(all.slice(2), first.state);
  assert.deepEqual([...first.rows, ...second.rows], whole);
});

test("lanes past the limit share the last column", () => {
  const { rows } = graph([c("m", "a", "p", "q", "r"), c("p", "a"), c("q", "a"), c("r", "a"), c("a")], undefined, undefined, 3);
  assert.deepEqual(cols(rows), [0, 1, 2, 2, 0]);
  assert.ok(rows.every((r) => r.lanesOut <= 3 && r.out.every((l) => l.to < 3)));
});

test("dimmed commits dim the lines below them", () => {
  const { rows } = graph([c("b", "a"), c("a")], undefined, (i) => i === 1);
  assert.deepEqual([rows[0].dim, rows[1].dim, rows[1].into[0].dim], [false, true, false]);
});
