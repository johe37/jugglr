import { test } from "node:test";
import assert from "node:assert/strict";
import { type HostPoint, nearest, peaks, segments, timeTicks, working } from "./host.ts";

const pt = (t: number, peak: number): HostPoint => [t, peak / 2, peak, 0, 0, 0, 0, 0, null, null];

test("splits the line where the hub did not run", () => {
  const runs = segments([[0], [60], [120], [600], [660]] as [number][], 60);
  assert.deepEqual(runs, [[[0], [60], [120]], [[600], [660]]]);
});

test("finds the nearest point, but not across a gap", () => {
  const pts = [[0], [60], [120]] as [number][];
  assert.deepEqual(nearest(pts, 70, 60), [60]);
  assert.deepEqual(nearest(pts, 125, 60), [120]);
  assert.equal(nearest(pts, 400, 60), null);
  assert.equal(nearest([], 0, 60), null);
});

test("keeps peaks apart", () => {
  const p = peaks([pt(0, 90), pt(60, 95), pt(3600, 50), pt(7200, 70)], 3, 1800);
  assert.deepEqual(p.map((x) => x[0]), [60, 7200, 3600]);
});

test("counts working agents per step", () => {
  const w = working([[0, 120, "working"], [60, 120, "polling"], [0, 120, "waiting"]], 0, 120, 60);
  assert.deepEqual(w, [[0, 1], [60, 2]]);
});

test("labels every three hours for a day, and every day for a week", () => {
  const from = new Date(2026, 11, 1, 0, 30).getTime() / 1000;
  assert.equal(timeTicks(from, from + 86400).length, 8);
  assert.equal(timeTicks(from, from + 7 * 86400).length, 7);
});
