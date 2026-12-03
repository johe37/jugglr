import { test } from "node:test";
import assert from "node:assert/strict";
import { bytes, forecast, span } from "./now.ts";

const H = 3600;

test("forecasts a limit from the last hour", () => {
  // 20% an hour ago, 40% now: 20% an hour, so 100% in three hours, before the reset in four.
  const f = forecast([[0, 10], [5 * H - 2 * H, 20]], 40, 8 * H, 5 * H, 4 * H, H)!;
  assert.equal(Math.round(f.rate), 20);
  assert.equal(f.full, 4 * H + 3 * H);
  assert.equal(f.atReset, 100);
});

test("counts from zero when the window began within the look-back", () => {
  // Window from 3h; now 3.5h at 10%: 20% an hour.
  const f = forecast([], 10, 8 * H, 5 * H, 3.5 * H, H)!;
  assert.equal(Math.round(f.rate), 20);
  assert.equal(f.full, null);
  assert.equal(Math.round(f.atReset), 10 + 20 * 4.5);
});

test("says nothing without a base or with too short a time", () => {
  assert.equal(forecast([], 10, 7 * H, 5 * H, 4 * H, H), null);
  assert.equal(forecast([], 10, 9 * H - 120, 5 * H, 4 * H, H), null);
});

test("keeps a still limit still", () => {
  const f = forecast([[3 * H, 30]], 30, 8 * H, 5 * H, 4.5 * H, H)!;
  assert.deepEqual(f, { rate: 0, full: null, atReset: 30 });
});

test("formats sizes and times", () => {
  assert.equal(bytes(512 * 1024), "512 KB");
  assert.equal(bytes(1.5 * 1024 ** 3), "1.5 GB");
  assert.equal(span(125), "2m 5s");
  assert.equal(span(2 * H + 60), "2h 1m");
});
