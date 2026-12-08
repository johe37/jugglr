import type { Agent, ScheduleDraft, ScheduleRun, When, Workspace } from "./api";
import { state } from "./store";

export const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const SHORT_DAYS = DAYS.map((d) => d.slice(0, 3));
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function describeWhen(w: When): string {
  switch (w.kind) {
    case "daily":
      return `Every day at ${w.time}`;
    case "weekdays":
      return `Every weekday at ${w.time}`;
    case "weekly":
      return `Every ${DAYS[w.day]} at ${w.time}`;
    case "once": {
      const [y, m, d] = w.date.split("-").map(Number);
      const day = new Date(y!, m! - 1, d!);
      return `Once, ${SHORT_DAYS[day.getDay()]} ${d} ${MONTHS[m! - 1]} at ${w.time}`;
    }
    case "cron":
      return `Custom: ${w.cron}`;
  }
}

const pad = (n: number) => String(n).padStart(2, "0");
export const clock = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** "today 14:00", "tomorrow, Wed 06:00", "Mon 05:00", "24 Dec 06:00": a time in words, near or far. */
export function when(ts: number, nowMs = Date.now()): string {
  const d = new Date(ts * 1000);
  const days = Math.round((dayStart(d) - dayStart(new Date(nowMs))) / 86_400_000);
  const day = SHORT_DAYS[d.getDay()];
  if (days === 0) return `today ${clock(d)}`;
  if (days === 1) return `tomorrow, ${day} ${clock(d)}`;
  if (days === -1) return `yesterday ${clock(d)}`;
  if (days > 1 && days < 7) return `${day} ${clock(d)}`;
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${clock(d)}`;
}

/** The skill a task runs, such as deps-update for "/deps-update minor only". */
export const skillOf = (prompt: string) => /^\/(\S+)/.exec(prompt.trim())?.[1] ?? null;

/** Like the hub's branch name part, to show where a run will work. */
export function slug(prompt: string): string {
  const p = prompt.trim();
  const words = p.startsWith("/") ? (p.slice(1).split(/\s+/)[0] ?? "").replace(/:/g, "-") : p.split(/\s+/).slice(0, 4).join("-");
  const s = words
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/, "");
  return s || "task";
}

export type RunState = "working" | "waiting" | "done" | "failed" | "merged" | "closed";

export interface RunView {
  state: RunState;
  ws: Workspace | undefined;
  agent: Agent | undefined;
  commits: number;
  /** Changed files the agent did not commit. */
  files: number;
}

/** Where a run is: its workspace and agent from the live state. */
export function view(r: ScheduleRun): RunView {
  const ws = r.dir ? state.workspaces.find((w) => w.path === r.dir) ?? state.workspaces.find((w) => w.name === r.workspace && w.path.startsWith(r.dir!)) : undefined;
  const agents = state.agents.filter((a) => (ws && a.workspace === ws.name) || (r.dir && a.path === r.dir));
  const agent = agents.find((a) => a.status === "waiting") ?? agents.find((a) => a.status === "working") ?? agents[0];
  const commits = ws?.git?.base_ahead ?? 0;
  const files = ws?.git?.files.length ?? 0;
  const s: RunState = r.error
    ? "failed"
    : r.merged
      ? "merged"
      : !ws
        ? "closed"
        : agent?.status === "waiting"
          ? "waiting"
          : agent?.status === "working" || agent?.status === "polling"
            ? "working"
            : "done";
  return { state: s, ws, agent, commits, files };
}

/** Runs that wait for you: an agent that asks, or a run that failed to start. */
export const runsNeedingYou = () => state.schedules.runs.filter((r) => ["waiting", "failed"].includes(view(r).state)).length;

export const TEMPLATES: { title: string; text: string; prompt: string; when: When }[] = [
  {
    title: "Update dependencies",
    text: "Bump to the latest minor versions and run the tests.",
    prompt: "Update the dependencies to their latest minor versions. Run the tests. Commit the update if they pass, and say what changed.",
    when: { kind: "weekly", day: 1, time: "05:00" },
  },
  {
    title: "Fix flaky tests",
    text: "Run the tests a few times and fix any that fail now and then.",
    prompt: "Run the test suite three times. Fix the tests that fail only some of the time, and commit each fix on its own.",
    when: { kind: "weekdays", time: "06:00" },
  },
  {
    title: "Summarize yesterday",
    text: "A short summary of the last day's commits. Changes no files.",
    prompt: "Summarize the commits from the last 24 hours in this repository in a few short points. Do not change any files.",
    when: { kind: "weekdays", time: "07:00" },
  },
];

export const blankDraft = (path: string, prompt = "", w: When = { kind: "weekdays", time: "06:00" }): ScheduleDraft => ({
  path,
  prompt,
  when: w,
  permission: "accept_edits",
  model: "",
  tools: "",
});
