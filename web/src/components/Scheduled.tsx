import { For, Match, Show, Switch, createMemo } from "solid-js";
import type { Schedule, ScheduleRun } from "../api";
import { TEMPLATES, blankDraft, clock, describeWhen, skillOf, view, when, type RunState, type RunView } from "../schedule";
import { act, ask, go, setScheduleForm, state } from "../store";
import { cls } from "../util";
import { Clock, Folder, Play, Plus, Rename, Trash, X } from "./icons";
import { Button, IconButton, Spinner, Toggle } from "./ui";

const LABEL: Record<RunState, string> = { working: "Working", waiting: "Needs you", done: "Done", failed: "Failed", closed: "Closed" };
const TONE: Record<RunState, string> = {
  working: "bg-working-soft text-working",
  waiting: "bg-waiting-soft text-waiting",
  done: "bg-idle-soft text-idle",
  failed: "bg-danger-soft text-danger",
  closed: "bg-hover text-fg-3",
};

function StatePill(p: { state: RunState }) {
  return (
    <span class={cls("inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium", TONE[p.state])}>
      <Show when={p.state === "working"} fallback={<span class="size-1.5 rounded-full bg-current" />}>
        <Spinner size={10} />
      </Show>
      {LABEL[p.state]}
    </span>
  );
}

function Task(p: { prompt: string; class?: string }) {
  const first = () => p.prompt.split("\n")[0] ?? "";
  return (
    <span class={cls("min-w-0 truncate", skillOf(p.prompt) ? "font-mono text-sm" : "text-base", p.class)} title={p.prompt}>
      {first()}
    </span>
  );
}

/** What the run did, in a line or two: the agent's question, its last words, or why it stopped. */
function Story(p: { run: ScheduleRun; v: RunView }) {
  const a = () => p.v.agent;
  return (
    <Switch>
      <Match when={p.v.state === "failed"}>
        <p class="text-sm text-danger">{p.run.error}</p>
      </Match>
      <Match when={p.run.needs_trust}>
        <p class="text-sm text-fg">Claude asks if it may trust this folder. It asks once per folder.</p>
      </Match>
      <Match when={p.v.state === "closed"}>
        <p class="text-sm text-fg-3">Its window was closed.</p>
      </Match>
      <Match when={p.v.state === "waiting" && a()}>
        <p class="text-sm text-fg">{a()!.message ?? "The agent waits for you."}</p>
      </Match>
      <Match when={a()?.reply}>
        <p class="line-clamp-2 text-sm text-fg-2">“{a()!.reply}”</p>
      </Match>
      <Match when={p.v.state === "working"}>
        <p class="text-sm text-fg-3">{!a() ? "Starting" : a()!.tool ? `Running ${a()!.tool}` : "Started"}</p>
      </Match>
    </Switch>
  );
}

function RunRow(p: { run: ScheduleRun }) {
  const v = createMemo(() => view(p.run));
  const r = () => p.run;
  const open = () => v().agent && go({ view: "agent", key: v().agent!.key });
  const remove = () => {
    const dismiss = () => void act({ type: "schedule_dismiss", run: r().id });
    if (!r().open) return dismiss();
    ask({ title: "Close this run?", body: "This closes the agent's window and takes the run off the list. Files it changed stay.", confirm: "Close", run: dismiss });
  };
  return (
    <li class="flex flex-col gap-1.5 rounded-lg px-3 py-2.5 hover:bg-hover/40">
      <div class="flex min-w-0 items-center gap-2">
        <StatePill state={v().state} />
        <Task prompt={r().prompt} class="text-fg" />
        <span class="ml-auto shrink-0 text-xs text-fg-3" title={new Date(r().started * 1000).toLocaleString()}>
          {when(r().started)}
        </span>
        <Show when={!r().open}>
          <IconButton label="Remove from the list" class="-my-1 -mr-1.5 size-7" onClick={remove}>
            <X size={13} />
          </IconButton>
        </Show>
      </div>
      <div class="pl-1">
        <Story run={r()} v={v()} />
        <Show when={r().late_for}>
          {(t) => (
            <p class="mt-0.5 text-xs text-fg-3">
              jugglr was not running at {clock(new Date(t() * 1000))}. Ran at {clock(new Date(r().started * 1000))} instead.
            </p>
          )}
        </Show>
      </div>
      <Show when={r().open}>
        <div class="flex flex-wrap items-center justify-end gap-1.5 pl-1">
          <Show when={r().needs_trust}>
            <Button size="sm" variant="approve" onClick={() => void act({ type: "schedule_trust", run: r().id })} title={r().dir ?? undefined}>
              Trust the folder
            </Button>
          </Show>
          <Show when={v().state === "waiting" && v().agent?.needs_permission}>
            <Button size="sm" variant="approve" onClick={() => void act({ type: "approve", agent: v().agent!.key, pending_tool: v().agent!.pending_tool })}>
              Allow
            </Button>
            <Button size="sm" variant="secondary" onClick={() => void act({ type: "deny", agent: v().agent!.key, pending_tool: v().agent!.pending_tool })}>
              Deny
            </Button>
          </Show>
          <Show when={v().agent}>
            <Button size="sm" variant={v().state === "waiting" ? "primary" : "secondary"} onClick={open}>
              Open
            </Button>
          </Show>
          <Button size="sm" variant="ghost" onClick={remove}>
            Close
          </Button>
        </div>
      </Show>
    </li>
  );
}

function ScheduleRow(p: { s: Schedule }) {
  const s = () => p.s;
  const remove = () =>
    ask({
      title: "Delete this schedule?",
      body: "It stops running. Its folder and earlier runs stay.",
      confirm: "Delete",
      danger: true,
      run: () => void act({ type: "schedule_delete", id: s().id }),
    });
  const status = () => (s().next ? `Next: ${when(s().next!)}` : s().enabled ? (s().when.kind === "once" ? "Ran" : "Never runs") : "Paused");
  return (
    <li class="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-3 py-2 hover:bg-hover/40">
      <Toggle label={s().enabled ? "On. Turn off to pause it." : "Paused. Turn on to resume it."} on={s().enabled} onChange={(on) => void act({ type: "schedule_pause", id: s().id, paused: !on })} />
      <div class={cls("flex min-w-0 flex-1 flex-col", !s().enabled && "opacity-60")}>
        <div class="flex min-w-0 items-center gap-2">
          <Task prompt={s().prompt} class="text-fg" />
        </div>
        <span class="text-sm text-fg-2">
          {describeWhen(s().when)} <span class="text-fg-3">· {status()}</span>
        </span>
        <span class="flex items-center gap-1 truncate text-xs text-fg-3" title="Every run starts in this folder">
          <Folder size={11} class="shrink-0" />
          {s().short_dir}
        </span>
      </div>
      <div class="flex items-center gap-0.5">
        <IconButton label="Run now" onClick={() => void act({ type: "schedule_run_now", schedule: s() }, { key: `run:${s().id}` })}>
          <Play size={13} />
        </IconButton>
        <IconButton label="Edit" onClick={() => setScheduleForm({ draft: { ...s() } })}>
          <Rename size={13} />
        </IconButton>
        <IconButton label="Delete" onClick={remove}>
          <Trash size={13} />
        </IconButton>
      </div>
    </li>
  );
}

function Summary(p: { runs: ScheduleRun[] }) {
  const counts = () => {
    const c: Partial<Record<RunState, number>> = {};
    for (const r of p.runs) {
      const s = view(r).state;
      c[s] = (c[s] ?? 0) + 1;
    }
    return c;
  };
  const parts = () => {
    const c = counts();
    return [
      c.waiting && { text: `${c.waiting} need${c.waiting === 1 ? "s" : ""} you`, cls: "text-waiting font-medium" },
      c.failed && { text: `${c.failed} failed`, cls: "text-danger font-medium" },
      c.working && { text: `${c.working} working`, cls: "text-fg-2" },
      c.done && { text: `${c.done} done`, cls: "text-fg-2" },
    ].filter(Boolean) as { text: string; cls: string }[];
  };
  return (
    <p class="text-base text-fg-2">
      {p.runs.length} run{p.runs.length === 1 ? "" : "s"} in the last day
      <For each={parts()}>{(x) => <> · <span class={x.cls}>{x.text}</span></>}</For>
    </p>
  );
}

/** Tasks that start an agent at set times, and what their runs did. */
export function ScheduledView() {
  const runs = () => state.schedules.runs;
  const recent = () => runs().filter((r) => r.started > Date.now() / 1000 - 86_400);
  const schedules = () => state.schedules.schedules;
  const newSchedule = () => setScheduleForm({ draft: blankDraft() });
  return (
    <div class="mx-auto w-full max-w-4xl px-4 pb-24 pt-6 sm:px-8">
      <header class="mb-6 flex flex-wrap items-start gap-3">
        <div class="min-w-0 flex-1">
          <h1 class="text-xl font-semibold tracking-[-0.02em] text-fg">Scheduled</h1>
          <p class="mt-0.5 text-fg-2">Tasks that start an agent at set times. Each schedule has its own folder; name the repo in the task when it should work on one.</p>
        </div>
        <Button variant="primary" onClick={newSchedule}>
          <Plus size={13} /> New
        </Button>
      </header>

      <Show
        when={schedules().length || runs().length}
        fallback={
          <div class="mt-10 flex flex-col items-center text-center">
            <div class="grid size-11 place-items-center rounded-xl bg-accent-soft text-accent">
              <Clock size={22} />
            </div>
            <h2 class="mt-3 text-lg font-semibold text-fg">Nothing scheduled yet</h2>
            <p class="mt-1 max-w-md text-fg-2">Let an agent do a task while you are away. In the morning you see what it did.</p>
            <div class="mt-6 grid w-full gap-3 text-left sm:grid-cols-3">
              <For each={TEMPLATES}>
                {(t) => (
                  <button
                    type="button"
                    class="flex flex-col gap-1 rounded-xl border border-line bg-panel p-4 hover:border-accent/50 hover:bg-hover/40"
                    onClick={() => setScheduleForm({ draft: blankDraft(t.prompt, t.when) })}
                  >
                    <span class="font-medium text-fg">{t.title}</span>
                    <span class="text-sm text-fg-2">{t.text}</span>
                    <span class="mt-1 text-xs text-fg-3">{describeWhen(t.when)}</span>
                  </button>
                )}
              </For>
            </div>
            <p class="mt-6 text-sm text-fg-3">
              You can also schedule any skill from the <a class="text-accent hover:underline" href="#/skills">Skills</a> view.
            </p>
          </div>
        }
      >
        <Show when={runs().length}>
          <section class="mb-8">
            <div class="mb-2 flex items-baseline gap-3 px-1">
              <h2 class="text-sm font-medium uppercase tracking-wide text-fg-3">Runs</h2>
              <Show when={recent().length}>
                <Summary runs={recent()} />
              </Show>
            </div>
            <ul class="flex flex-col divide-y divide-line rounded-xl border border-line bg-panel">
              <For each={runs()}>{(r) => <RunRow run={r} />}</For>
            </ul>
          </section>
        </Show>
        <section>
          <h2 class="mb-2 px-1 text-sm font-medium uppercase tracking-wide text-fg-3">Schedules</h2>
          <Show
            when={schedules().length}
            fallback={<p class="rounded-xl border border-dashed border-line px-4 py-6 text-center text-fg-3">No schedules. The runs above were started by hand.</p>}
          >
            <ul class="flex flex-col divide-y divide-line rounded-xl border border-line bg-panel">
              <For each={schedules()}>{(s) => <ScheduleRow s={s} />}</For>
            </ul>
          </Show>
        </section>
      </Show>
    </div>
  );
}
