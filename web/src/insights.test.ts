import { test } from "node:test";
import assert from "node:assert/strict";
import { cost, niceTicks, repoName, summarize, type Report } from "./insights.ts";

const at = (d: string) => new Date(d).getTime() / 1000;

test("prices replies by the most specific model", () => {
  const t = { input: 1e6, output: 1e6, cache_read: 1e6, cache_write: 1e6, replies: 1 };
  assert.equal(cost("claude-opus-5-5", t), 4 + 20 + 0.2 + 5);
  assert.equal(cost("claude-opus-5", t), 5 + 25 + 0.5 + 6.25);
  assert.equal(cost("gpt-9", t), null);
});

test("names repositories", () => {
  assert.equal(repoName("/var/home/me/repos/jugglr"), "jugglr");
  assert.equal(repoName("/home/me"), "~");
  assert.equal(repoName(""), "Unknown");
});

test("rounds scale ticks", () => {
  assert.deepEqual(niceTicks(170), [0, 50, 100, 150, 200]);
  assert.deepEqual(niceTicks(0), [0, 1]);
});

test("splits the period from the one before and filters", () => {
  const until = at("2026-11-28T12:00:00");
  const r: Report = {
    ready: true,
    tokens: [
      [at("2026-11-27T10:00:00"), "/r/a", "claude-opus-5-5", 10, 5, 100, 0, 2],
      [at("2026-11-28T09:00:00"), "/r/b", "claude-haiku-5-5", 1, 1, 0, 0, 1],
      [at("2026-11-20T09:00:00"), "/r/a", "claude-opus-5-5", 7, 0, 0, 0, 1],
    ],
    prompts: [[at("2026-11-27T10:00:00"), "/r/a", 3]],
    tools: [[at("2026-11-27T10:00:00"), "Bash", 4]],
    commands: [
      [at("2026-11-27T10:00:00"), "/r/a", "git status", 2],
      [at("2026-11-27T11:00:00"), "/r/b", "git commit", 1],
      [at("2026-11-27T11:00:00"), "/r/a", "rg", 5],
    ],
    sessions: [["/r/a", at("2026-11-27T10:00:00"), at("2026-11-27T11:00:00")]],
    limits: [],
  };
  const s = summarize(r, 7, until, { repo: null, model: null });
  assert.equal(s.cur.tokens.input, 11);
  assert.equal(s.prev.tokens.input, 7);
  assert.equal(s.cur.prompts, 3);
  assert.equal(s.cur.sessions, 1);
  assert.equal(s.days.length, 7);
  assert.deepEqual(s.palette, ["claude-opus-5-5", "claude-haiku-5-5"]);
  assert.deepEqual(s.tools, [{ name: "Bash", calls: 4 }]);
  const a = summarize(r, 7, until, { repo: "a", model: null });
  assert.equal(a.cur.tokens.input, 10);
  assert.deepEqual(a.palette, s.palette);
  assert.deepEqual(
    s.commands.map((c) => [c.name, c.runs, c.subs.map((x) => x.name)]),
    [["rg", 5, []], ["git", 3, ["status", "commit"]]],
  );
  assert.deepEqual(a.commands.map((c) => [c.name, c.runs]), [["rg", 5], ["git", 2]]);
  assert.deepEqual(a.tools, s.tools);
});
