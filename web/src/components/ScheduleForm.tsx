import { For, Show, createEffect, createResource, createSignal, on } from "solid-js";
import { getJSON, type Permission, type When } from "../api";
import { DAYS, describeWhen, slug, when as inWords } from "../schedule";
import { act, go, isBusy, scheduleForm, setScheduleForm, state, toast } from "../store";
import { MODELS, cls } from "../util";
import { Check, ChevronDown, Clock, Play } from "./icons";
import { Button } from "./ui";

type Kind = When["kind"];

const field = "h-8 rounded-md border border-line-strong bg-bg px-2.5 text-sm text-fg outline-none focus:border-accent/60";

const today = () => {
  const d = new Date(Date.now() + 86_400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** Make or change a scheduled task: what, where, when. Says in words when it runs next and what it may touch. */
export function ScheduleForm() {
  const [path, setPath] = createSignal("");
  const [prompt, setPrompt] = createSignal("");
  const [args, setArgs] = createSignal("");
  const [kind, setKind] = createSignal<Kind>("weekdays");
  const [time, setTime] = createSignal("06:00");
  const [day, setDay] = createSignal(1);
  const [date, setDate] = createSignal(today());
  const [cron, setCron] = createSignal("0 6 * * 1-5");
  const [permission, setPermission] = createSignal<Permission>("accept_edits");
  const [model, setModel] = createSignal("");
  const [tools, setTools] = createSignal("");
  const [advanced, setAdvanced] = createSignal(false);
  let first!: HTMLElement;

  createEffect(
    on(scheduleForm, (f) => {
      if (!f) return;
      const d = f.draft;
      setPath(d.path);
      setPrompt(d.prompt);
      setArgs("");
      setPermission(d.permission);
      setModel(d.model);
      setTools(d.tools);
      const w = d.when;
      setKind(w.kind);
      if ("time" in w) setTime(w.time);
      if (w.kind === "weekly") setDay(w.day);
      if (w.kind === "once") setDate(w.date);
      if (w.kind === "cron") setCron(w.cron);
      setAdvanced(w.kind === "cron" || !!d.model || !!d.tools || d.permission !== "accept_edits");
      queueMicrotask(() => first?.focus());
    }),
  );

  const skill = () => scheduleForm()?.skill;
  const editing = () => !!scheduleForm()?.draft.id;
  const task = () => (skill() ? `/${skill()!.command} ${args()}`.trim() : prompt().trim());
  const timing = (): When => {
    switch (kind()) {
      case "daily":
        return { kind: "daily", time: time() };
      case "weekdays":
        return { kind: "weekdays", time: time() };
      case "weekly":
        return { kind: "weekly", day: day(), time: time() };
      case "once":
        return { kind: "once", date: date(), time: time() };
      case "cron":
        return { kind: "cron", cron: cron() };
    }
  };
  const [next] = createResource(
    () => (scheduleForm() ? JSON.stringify(timing()) : null),
    (w) => getJSON<{ next: number | null; error: string | null }>(`/api/schedule/next?when=${encodeURIComponent(w)}`).catch(() => ({ next: null, error: null })),
  );
  const draft = () => ({ id: scheduleForm()?.draft.id, path: path(), prompt: task(), when: timing(), permission: permission(), model: model(), tools: tools() });
  const workspaces = () => {
    const list = state.workspaces.filter((w) => w.path !== state.chat_dir && w.git).map((w) => ({ path: w.path, label: w.name }));
    // A schedule's repo may have no open workspace.
    if (path() && !list.some((w) => w.path === path())) list.unshift({ path: path(), label: path().replace(state.home, "~") });
    return list;
  };
  const repoName = () => path().split("/").filter(Boolean).pop() ?? "";
  const missing = () => (!task() ? "Write what the agent should do" : !path() ? "Pick a workspace" : null);

  const close = () => setScheduleForm(null);
  const save = async () => {
    if (missing()) return toast(missing()!, true);
    const r = await act({ type: "schedule_save", schedule: draft() }, { key: "schedule-save", quiet: true });
    if (!r.ok) return;
    close();
    const n = next.latest?.next;
    toast(n ? `${r.message}. Next run: ${inWords(n)}` : (r.message ?? "Saved"), false, { label: "Show", run: () => go({ view: "scheduled" }) });
  };
  const runNow = async () => {
    if (missing()) return toast(missing()!, true);
    const r = await act({ type: "schedule_run_now", schedule: draft() }, { key: "schedule-run-now", quiet: true });
    if (!r.ok) return;
    toast("Started a test run. The schedule is not saved yet.", false, r.workspace ? { label: "Open", run: () => (close(), go({ view: "workspace", name: r.workspace!, window: null })) } : undefined);
  };

  const Option = (p: { value: Kind; label: string; children?: any }) => (
    <label class={cls("flex min-h-9 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1", kind() === p.value ? "bg-accent/10" : "hover:bg-hover")}>
      <input type="radio" name="schedule-kind" class="accent-[var(--accent)]" checked={kind() === p.value} onChange={() => setKind(p.value)} />
      <span class="w-28 shrink-0 text-sm text-fg">{p.label}</span>
      <Show when={kind() === p.value}>
        <div class="flex flex-wrap items-center gap-2 text-sm text-fg-2">{p.children}</div>
      </Show>
    </label>
  );
  const At = () => (
    <>
      at <input type="time" class={field} value={time()} onInput={(e) => e.currentTarget.value && setTime(e.currentTarget.value)} />
    </>
  );

  return (
    <Show when={scheduleForm()}>
      <div class="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/30 px-4 py-[8vh] backdrop-blur-[2px] animate-fade-in" onMouseDown={(e) => e.target === e.currentTarget && close()}>
        <div
          class="w-full max-w-xl rounded-xl border border-line-strong bg-raised shadow-float animate-pop-in"
          role="dialog"
          aria-label="Schedule a task"
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Escape") close();
          }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <div class="flex items-center gap-2 px-5 pt-4">
              <div class="grid size-7 place-items-center rounded-lg bg-accent-soft text-accent">
                <Clock size={15} />
              </div>
              <h2 class="min-w-0 truncate text-lg font-semibold text-fg">
                {editing() ? "Edit schedule" : skill() ? <>Schedule <span class="font-mono">/{skill()!.command}</span></> : "Schedule a task"}
              </h2>
            </div>

            <div class="flex flex-col gap-4 px-5 pt-4">
              <div>
                <label class="mb-1.5 block text-sm font-medium text-fg-2">Workspace</label>
                <select class={cls(field, "w-full")} value={path()} onChange={(e) => setPath(e.currentTarget.value)}>
                  <Show when={!path()}>
                    <option value="">Pick a workspace</option>
                  </Show>
                  <For each={workspaces()}>{(w) => <option value={w.path}>{w.label}</option>}</For>
                </select>
              </div>

              <Show
                when={skill()}
                fallback={
                  <div>
                    <label class="mb-1.5 block text-sm font-medium text-fg-2">Task</label>
                    <textarea
                      ref={(el) => (first = el)}
                      rows={3}
                      value={prompt()}
                      onInput={(e) => setPrompt(e.currentTarget.value)}
                      placeholder="A skill like /review, or what to do in your own words"
                      class="w-full resize-y rounded-md border border-line-strong bg-bg px-2.5 py-2 text-sm text-fg outline-none placeholder:text-fg-3 focus:border-accent/60"
                    />
                  </div>
                }
              >
                {(s) => (
                  <div>
                    <label class="mb-1.5 block text-sm font-medium text-fg-2">Arguments</label>
                    <input ref={(el) => (first = el)} value={args()} onInput={(e) => setArgs(e.currentTarget.value)} placeholder={s().hint || "None needed"} class={cls(field, "w-full font-mono placeholder:text-fg-3")} />
                  </div>
                )}
              </Show>

              <div>
                <label class="mb-1 block text-sm font-medium text-fg-2">When</label>
                <div class="flex flex-col" role="radiogroup">
                  <Option value="weekdays" label="Every weekday">
                    <At />
                  </Option>
                  <Option value="daily" label="Every day">
                    <At />
                  </Option>
                  <Option value="weekly" label="Every week">
                    on
                    <select class={field} value={day()} onChange={(e) => setDay(Number(e.currentTarget.value))}>
                      <For each={DAYS}>{(d, i) => <option value={i()}>{d}</option>}</For>
                    </select>
                    <At />
                  </Option>
                  <Option value="once" label="Once">
                    on <input type="date" class={field} value={date()} onInput={(e) => e.currentTarget.value && setDate(e.currentTarget.value)} />
                    <At />
                  </Option>
                  <Show when={advanced() || kind() === "cron"}>
                    <Option value="cron" label="Cron line">
                      <input class={cls(field, "w-36 font-mono")} value={cron()} onInput={(e) => setCron(e.currentTarget.value)} aria-label="Cron line" />
                      <span class="text-xs text-fg-3">min hour day month weekday</span>
                    </Option>
                  </Show>
                </div>
              </div>

              <div class="rounded-lg border border-line bg-panel px-3 py-2.5 text-sm">
                <div class="flex items-start gap-2 text-fg">
                  <Check size={14} class="mt-0.5 shrink-0 text-idle" />
                  <span>
                    Runs in its own copy, on a new branch <span class="font-mono text-fg-2">scheduled/{slug(task())}-…</span>
                    <Show when={repoName()}> of {repoName()}</Show>. Your working tree is not touched.
                  </span>
                </div>
                <div class="mt-1 flex items-start gap-2 text-fg-2">
                  <Check size={14} class="mt-0.5 shrink-0 text-idle" />
                  <span>{permission() === "accept_edits" ? "Claude may edit files there. It asks you before it runs commands." : "Claude asks you before every change and command."}</span>
                </div>
              </div>

              <div class="flex items-center gap-2 text-sm" aria-live="polite">
                <Clock size={14} class="shrink-0 text-fg-3" />
                <Show when={next.latest?.error} fallback={<span class="text-fg">Next run: {next.latest?.next ? inWords(next.latest.next) : "…"}</span>}>
                  <span class="text-danger">{next.latest!.error}</span>
                </Show>
                <span class="ml-auto truncate text-xs text-fg-3">{describeWhen(timing())}</span>
              </div>

              <div>
                <button type="button" class="flex items-center gap-1 text-sm text-fg-2 hover:text-fg" onClick={() => setAdvanced(!advanced())} aria-expanded={advanced()}>
                  <ChevronDown size={13} class={cls("transition-transform", !advanced() && "-rotate-90")} />
                  Advanced
                </button>
                <Show when={advanced()}>
                  <div class="mt-2 grid grid-cols-[7rem_1fr] items-center gap-x-3 gap-y-2 text-sm">
                    <span class="text-fg-2">Permissions</span>
                    <select class={field} value={permission()} onChange={(e) => setPermission(e.currentTarget.value as Permission)}>
                      <option value="accept_edits">Edit files without asking</option>
                      <option value="ask">Ask for everything</option>
                    </select>
                    <span class="text-fg-2">Model</span>
                    <select class={field} value={model()} onChange={(e) => setModel(e.currentTarget.value)}>
                      <option value="">Claude's default</option>
                      <For each={MODELS}>{(m) => <option value={m.arg}>{m.label}</option>}</For>
                    </select>
                    <span class="text-fg-2">Allowed tools</span>
                    <input class={cls(field, "font-mono placeholder:text-fg-3")} value={tools()} onInput={(e) => setTools(e.currentTarget.value)} placeholder="Bash(cargo test:*) Bash(npm test:*)" />
                    <span />
                    <span class="text-xs text-fg-3">Tools Claude may use without asking. Without them, a run that needs a command waits for you.</span>
                  </div>
                </Show>
              </div>
            </div>

            <div class="mt-5 flex flex-wrap items-center gap-2 border-t border-line px-5 py-3">
              <Button type="button" variant="ghost" onClick={() => void runNow()} loading={isBusy("schedule-run-now")} title="Start a run now, to see what it does">
                <Play size={12} /> Run now
              </Button>
              <span class="flex-1" />
              <Button type="button" variant="secondary" onClick={close}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" loading={isBusy("schedule-save")} disabled={!!next.latest?.error}>
                {editing() ? "Save" : "Save schedule"}
              </Button>
            </div>
          </form>
        </div>
      </div>
    </Show>
  );
}
