import { For, Show, createMemo, createSignal } from "solid-js";
import { getJSON, type Workspace } from "../api";
import { workspaceRoute } from "../layout";
import { act, goWhenShown, isBusy, state } from "../store";
import { cls, safeResource } from "../util";
import { ChevronDown, Play, Refresh, Search, Sparkles } from "./icons";
import { Markdown } from "./Markdown";
import { Badge, Button, Empty, IconButton } from "./ui";

type Skill = { command: string; description: string; hint: string; scope: string; kind: "skill" | "command"; path: string; text: string };

// The project's own first, then the user's, plugins and claude.ai.
const rank = (scope: string) => (scope === "Project" ? 0 : scope === "User" ? 1 : scope.startsWith("Plugin") ? 2 : 3);
const body = (text: string) => text.replace(/^---\n[\s\S]*?\n---\n?/, "");

/** Start an agent in the workspace that runs /command with the arguments. */
async function run(ws: Workspace, s: Skill, args: string) {
  const r = await act({ type: "new_agent", path: ws.path, prompt: `/${s.command} ${args}`.trim() }, { key: `skill:${s.command}` });
  if (r.ok && r.workspace && r.window) await goWhenShown(r.workspace, r.window);
}

function SkillRow(p: { ws: Workspace; skill: Skill; open: boolean; toggle: () => void; compact?: boolean }) {
  const [args, setArgs] = createSignal("");
  const [read, setRead] = createSignal(false);
  return (
    <li class={cls("rounded-lg", p.open && "bg-panel ring-1 ring-line")}>
      <button type="button" class="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-hover" onClick={p.toggle} aria-expanded={p.open}>
        <Sparkles size={14} class="mt-1 shrink-0 text-accent" />
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-2">
            <span class="truncate font-mono text-sm text-fg">/{p.skill.command}</span>
            <Show when={p.skill.hint}>
              <span class="truncate font-mono text-xs text-fg-3">{p.skill.hint}</span>
            </Show>
          </div>
          <div class={cls("text-sm text-fg-2", !p.open && "line-clamp-2")}>{p.skill.description || <span class="text-fg-3">No description</span>}</div>
        </div>
        <ChevronDown size={13} class={cls("mt-1.5 shrink-0 text-fg-3 transition-transform", p.open && "rotate-180")} />
      </button>
      <Show when={p.open}>
        <div class="flex flex-col gap-2 px-2.5 pb-2.5">
          <form
            class="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void run(p.ws, p.skill, args());
            }}
          >
            <input
              ref={(el) => queueMicrotask(() => el.focus())}
              value={args()}
              onInput={(e) => setArgs(e.currentTarget.value)}
              onKeyDown={(e) => e.key === "Escape" && p.toggle()}
              placeholder={p.skill.hint || "Arguments (optional)"}
              class="h-8 min-w-0 flex-1 rounded-md border border-line-strong bg-raised px-2.5 font-mono text-sm outline-none placeholder:text-fg-3 focus:border-accent/60"
            />
            <Button size="sm" variant="primary" type="submit" loading={isBusy(`skill:${p.skill.command}`)}>
              <Play size={12} /> {p.compact ? "Run" : `Run in ${p.ws.name}`}
            </Button>
          </form>
          <div class="flex items-center gap-2 text-xs text-fg-3">
            <span class="min-w-0 flex-1 truncate" title={p.skill.path}>
              {p.skill.path}
            </span>
            <button type="button" class="shrink-0 hover:text-fg" onClick={() => setRead(!read())}>
              {read() ? "Hide" : "Read"} {p.skill.kind === "skill" ? "SKILL.md" : "command"}
            </button>
          </div>
          <Show when={read()}>
            <div class="max-h-96 overflow-auto rounded-md border border-line bg-raised p-3">
              <Markdown text={body(p.skill.text)} />
            </div>
          </Show>
        </div>
      </Show>
    </li>
  );
}

/** The skills and slash commands Claude finds in the workspace, grouped by where they come from, to run in a new agent. */
export function SkillList(p: { ws: Workspace; query?: string; compact?: boolean }) {
  const [list, { refetch }] = safeResource(
    () => p.ws.path,
    (path) => getJSON<{ skills: Skill[] }>(`/api/skills?path=${encodeURIComponent(path)}`),
  );
  const [open, setOpen] = createSignal<string | null>(null);
  const groups = createMemo(() => {
    const q = (p.query ?? "").trim().toLowerCase();
    const by = new Map<string, Skill[]>();
    for (const s of list.latest?.skills ?? []) {
      if (q && !`${s.command} ${s.description}`.toLowerCase().includes(q)) continue;
      by.set(s.scope, [...(by.get(s.scope) ?? []), s]);
    }
    return [...by.entries()].sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b));
  });
  return (
    <Show
      when={list.latest}
      fallback={
        <Show when={list.error} fallback={<p class="px-3 py-2 text-sm text-fg-3">Looking for skills…</p>}>
          <p class="px-3 py-2 text-sm text-danger">Could not read the skills.</p>
        </Show>
      }
    >
      <Show
        when={groups().length}
        fallback={
          <Empty icon={<Sparkles size={22} />} title={p.query ? "No skill matches" : "No skills"} class="p-6">
            Put a skill in <code>.claude/skills/&lt;name&gt;/SKILL.md</code> in the project or in your home folder.
          </Empty>
        }
      >
        <div class="flex flex-col gap-4">
          <For each={groups()}>
            {([scope, skills]) => (
              <section>
                <div class="mb-1 flex items-center gap-2 px-2.5">
                  <span class="text-xs font-medium uppercase tracking-wide text-fg-3">{scope}</span>
                  <Badge>{skills.length}</Badge>
                  <Show when={scope === groups()[0]![0]}>
                    <IconButton label="Reload" class="ml-auto" onClick={() => refetch()}>
                      <Refresh size={12} />
                    </IconButton>
                  </Show>
                </div>
                <ul class="flex flex-col gap-0.5">
                  <For each={skills}>
                    {(s) => {
                      const id = `${s.scope}/${s.command}`;
                      return <SkillRow ws={p.ws} skill={s} compact={p.compact} open={open() === id} toggle={() => setOpen(open() === id ? null : id)} />;
                    }}
                  </For>
                </ul>
              </section>
            )}
          </For>
        </div>
      </Show>
    </Show>
  );
}

function Filter(p: { value: string; set: (v: string) => void; class?: string }) {
  return (
    <label class={cls("flex h-8 min-w-0 items-center gap-2 rounded-lg border border-line-strong bg-raised px-2.5 focus-within:border-accent/60", p.class)}>
      <Search size={13} class="text-fg-3" />
      <input
        value={p.value}
        onInput={(e) => p.set(e.currentTarget.value)}
        onKeyDown={(e) => e.key === "Escape" && (p.set(""), e.currentTarget.blur())}
        placeholder="Filter skills"
        class="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-fg-3"
        data-filter
      />
    </label>
  );
}

export function SkillsPanel(p: { ws: Workspace }) {
  const [q, setQ] = createSignal("");
  return (
    <div class="flex flex-col gap-2 p-2">
      <Filter value={q()} set={setQ} />
      <SkillList ws={p.ws} query={q()} compact />
    </div>
  );
}

/** Browse every skill Claude finds for a workspace and start one there. */
export function SkillsView() {
  const workspaces = () => state.workspaces.filter((w) => w.path !== state.chat_dir);
  const start = () => {
    const r = workspaceRoute();
    return r?.view === "workspace" ? r.name : (workspaces()[0]?.name ?? null);
  };
  const [picked, setPicked] = createSignal<string | null>(null);
  const ws = () => workspaces().find((w) => w.name === (picked() ?? start())) ?? workspaces()[0];
  const [q, setQ] = createSignal("");
  return (
    <div class="mx-auto w-full max-w-4xl px-4 pb-24 pt-6 sm:px-8">
      <header class="mb-5">
        <h1 class="text-xl font-semibold tracking-[-0.02em] text-fg">Skills</h1>
        <p class="mt-0.5 text-fg-2">The skills and slash commands Claude has. Pick one to run it in a new agent.</p>
      </header>
      <Show when={ws()} fallback={<Empty icon={<Sparkles size={22} />} title="No workspace" class="mt-16">Open a workspace to see the skills you can run in it.</Empty>}>
        {(w) => (
          <>
            <div class="mb-4 flex flex-wrap items-center gap-2">
              <label class="flex h-8 items-center gap-2 rounded-lg border border-line-strong bg-raised pl-2.5 pr-1 text-sm">
                <span class="text-fg-3">Workspace</span>
                <select class="h-full bg-transparent pr-1 text-fg outline-none" value={w().name} onChange={(e) => setPicked(e.currentTarget.value)}>
                  <For each={workspaces()}>{(x) => <option value={x.name}>{x.name}</option>}</For>
                </select>
              </label>
              <Filter value={q()} set={setQ} class="flex-1 sm:max-w-xs" />
            </div>
            <SkillList ws={w()} query={q()} />
          </>
        )}
      </Show>
    </div>
  );
}
