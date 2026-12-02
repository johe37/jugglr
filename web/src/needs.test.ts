import { test } from "node:test";
import assert from "node:assert/strict";
import { needChain, needEdges } from "./needs.ts";

const jobs = [
  { name: "pull", needs: null },
  { name: "build", needs: ["pull"] },
  { name: "test", needs: ["build", "gone"] },
  { name: "lint", needs: [] },
  { name: "deploy", needs: ["test", "deploy"] },
];

test("edges skip needs on missing jobs and on the job itself", () => {
  assert.deepEqual(needEdges(jobs), [
    ["pull", "build"],
    ["build", "test"],
    ["test", "deploy"],
  ]);
});

test("the chain goes both up and down through every step", () => {
  assert.deepEqual([...needChain(needEdges(jobs), "build")].sort(), ["build", "deploy", "pull", "test"]);
});

test("a job without needs is alone in its chain", () => {
  assert.deepEqual([...needChain(needEdges(jobs), "lint")], ["lint"]);
});

test("a job that two jobs need does not pull in its siblings", () => {
  const e = needEdges([{ name: "a" }, { name: "b", needs: ["a"] }, { name: "c", needs: ["a"] }]);
  assert.deepEqual([...needChain(e, "b")].sort(), ["a", "b"]);
});
