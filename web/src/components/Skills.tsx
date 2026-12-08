import { For, Show, createMemo, createSignal, type JSX } from "solid-js";
import { getJSON, type Workspace } from "../api";
import { act, goWhenShown, isBusy, setScheduleForm, state } from "../store";
import { blankDraft } from "../schedule";
import { cls, safeResource } from "../util";
import { Bot, ChevronDown, Clock, Play, Plus, Refresh, Rename, Search, Sparkles } from "./icons";
import { Markdown } from "./Markdown";
import { Badge, Button, Empty, IconButton } from "./ui";

/** repo is set for a project's skill in the list of every skill: Claude finds it only when it starts there. */
type Skill = { command: string; description: string; hint: string; scope: string; kind: "skill" | "command"; path: string; file: string; editable: boolean; text: string; repo: string | null; repo_name: string | null };
type Where = "project" | "user";

// In a workspace, the project's own come first; in the list of every skill, the ones Claude has everywhere do.
const rank = (scope: string, inWorkspace: boolean) => {
  if (scope.startsWith("Project")) return inWorkspace ? 0 : 4;
  return scope === "User" ? 1 : scope.startsWith("Plugin") ? 2 : 3;
};
const group = (s: Skill) => (s.repo_name ? `Project · ${s.repo_name}` : s.scope);
const body = (text: string) => text.replace(/^---\n[\s\S]*?\n---\n?/, "");

/** Start an agent in path that runs /command with the arguments. */
async function run(path: string, s: Skill, args: string) {
  const r = await act({ type: "new_agent", path, prompt: `/${s.command} ${args}`.trim() }, { key: `skill:${s.command}` });
  if (r.ok && r.workspace && r.window) await goWhenShown(r.workspace, r.window);
}

const field = "w-full rounded-md border border-line-strong bg-raised px-2.5 text-sm outline-none placeholder:text-fg-3 focus:border-accent/60";

/** Where a skill runs: in the workspace it is listed for, its own repo, or as a chat outside any repo. */
const place = (s: Skill, ws?: Workspace) => ws?.path ?? s.repo ?? state.chat_dir;

function SkillRow(p: { ws?: Workspace; skill: Skill; open: boolean; toggle: () => void; reload: () => void; compact?: boolean }) {
  const [args, setArgs] = createSignal("");
  const [read, setRead] = createSignal(false);
  const [editing, setEditing] = createSignal<string | null>(null);
  const save = async () => {
    const r = await act({ type: "save_skill", workspace: p.ws?.name, file: p.skill.file, old: p.skill.text, text: editing()! }, { key: `save-skill:${p.skill.file}` });
    if (r.ok) {
      setEditing(null);
      p.reload();
    }
  };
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
          <Show
            when={editing() === null}
            fallback={
              <div class="flex flex-col gap-2">
                <textarea
                  class="min-h-40 w-full resize-y rounded-lg border border-line bg-raised p-2 font-mono text-xs leading-relaxed outline-none focus:border-accent/60"
                  rows={Math.min(24, Math.max(8, editing()!.split("\n").length + 1))}
                  spellcheck={false}
                  aria-label={`Contents of ${p.skill.path}`}
                  value={editing()!}
                  onInput={(e) => setEditing(e.currentTarget.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setEditing(null);
                    if (e.key === "s" && (e.ctrlKey || e.metaKey)) (e.preventDefault(), void save());
                  }}
                />
                <div class="flex gap-2">
                  <Button size="sm" variant="primary" disabled={editing() === p.skill.text} loading={isBusy(`save-skill:${p.skill.file}`)} onClick={save}>
                    Save
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                    Cancel
                  </Button>
                </div>
              </div>
            }
          >
            <form
              class="flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void run(place(p.skill, p.ws), p.skill, args());
              }}
            >
              <input
                ref={(el) => queueMicrotask(() => el.focus())}
                value={args()}
                onInput={(e) => setArgs(e.currentTarget.value)}
                onKeyDown={(e) => e.key === "Escape" && p.toggle()}
                placeholder={p.skill.hint || (p.ws || p.skill.repo ? "Arguments (optional)" : "Arguments, such as a folder (optional)")}
                class={cls(field, "h-8 min-w-0 flex-1 font-mono")}
              />
              <Button size="sm" variant="primary" type="submit" loading={isBusy(`skill:${p.skill.command}`)}>
                <Play size={12} /> {p.compact || !(p.ws ?? p.skill.repo_name) ? "Run" : `Run in ${p.ws?.name ?? p.skill.repo_name}`}
              </Button>
              {/* A scheduled run starts outside the project, where its own skills are not found. */}
              <Show when={p.skill.scope !== "Project"}>
                <Button size="sm" variant="secondary" type="button" title="Run it at set times" onClick={() => setScheduleForm({ draft: blankDraft(), skill: { command: p.skill.command, hint: p.skill.hint } })}>
                  <Clock size={12} /> Schedule
                </Button>
              </Show>
            </form>
          </Show>
          <Show when={!p.ws && !p.skill.repo && editing() === null}>
            <p class="text-xs text-fg-3">Starts a chat outside any repo. Name a folder in the arguments if the skill needs one.</p>
          </Show>
          <div class="flex items-center gap-3 text-xs text-fg-3">
            <span class="min-w-0 flex-1 truncate" title={p.skill.path}>
              {p.skill.path}
            </span>
            <Show when={p.skill.editable && editing() === null}>
              <button type="button" class="flex shrink-0 items-center gap-1 hover:text-fg" onClick={() => (setRead(false), setEditing(p.skill.text))}>
                <Rename size={11} /> Edit
              </button>
            </Show>
            <Show when={editing() === null}>
              <button type="button" class="shrink-0 hover:text-fg" onClick={() => setRead(!read())}>
                {read() ? "Hide" : "Read"} {p.skill.kind === "skill" ? "SKILL.md" : "command"}
              </button>
            </Show>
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

function WherePick(p: { value: Where; set: (w: Where) => void; ws: Workspace }) {
  const opt = (w: Where, label: string, title: string) => (
    <button type="button" title={title} class={cls("rounded-md px-2.5 py-1 text-sm", p.value === w ? "bg-raised text-fg shadow-soft" : "text-fg-3 hover:text-fg")} onClick={() => p.set(w)}>
      {label}
    </button>
  );
  return (
    <div class="inline-flex rounded-lg bg-hover p-0.5">
      {opt("project", `Project ${p.ws.name}`, "In .claude/skills of the repo, for everyone who works in it")}
      {opt("user", "Only me", "In ~/.claude/skills, for every project")}
    </div>
  );
}

/** Make a skill: write it yourself, or describe it and let Claude write it. */
function NewSkill(p: { ws?: Workspace; skills: Skill[]; done: (opened?: string) => void }) {
  const [mode, setMode] = createSignal<"write" | "claude">("claude");
  // Without a workspace, a skill is your own: a project's is made from its workspace.
  const [where, setWhere] = createSignal<Where>(p.ws ? "project" : "user");
  const [name, setName] = createSignal("");
  const [description, setDescription] = createSignal("");
  const [text, setText] = createSignal("");
  const [idea, setIdea] = createSignal("");
  const slug = (v: string) => v.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+/, "").slice(0, 64);
  const create = async () => {
    const r = await act({ type: "create_skill", workspace: p.ws?.name, scope: where(), name: name(), description: description(), text: text() }, { key: "create-skill" });
    if (r.ok) p.done(`${where() === "project" ? "Project" : "User"}/${name()}`);
  };
  // skill-creator knows how to write a good skill; without it Claude gets the rules in the prompt.
  const creator = () => p.skills.find((s) => s.command.split(":").pop() === "skill-creator");
  const ask = async () => {
    const dir = where() === "project" ? ".claude/skills in the repo root" : "~/.claude/skills";
    const read = p.ws ? "Read the project first, so the skill fits it. " : "";
    const task = `Write a Claude Code skill that does this: ${idea().trim()}\n\n${read}Save it as <name>/SKILL.md in ${dir}. Give it front matter with a short lowercase name and a description that says what the skill does and when Claude should use it.`;
    const prompt = creator() ? `/${creator()!.command} ${task}` : task;
    const r = await act({ type: "new_agent", path: p.ws?.path ?? state.chat_dir, prompt }, { key: "create-skill" });
    if (!r.ok) return;
    p.done();
    if (r.workspace && r.window) await goWhenShown(r.workspace, r.window);
  };
  return (
    <div class="mb-4 flex flex-col gap-3 rounded-xl border border-line bg-panel p-3 shadow-soft" onKeyDown={(e) => e.key === "Escape" && p.done()}>
      <div class="flex flex-wrap items-center gap-2">
        <div class="inline-flex rounded-lg bg-hover p-0.5">
          <For each={[["claude", "Let Claude write it"], ["write", "Write it yourself"]] as const}>
            {([m, label]) => (
              <button type="button" class={cls("rounded-md px-2.5 py-1 text-sm", mode() === m ? "bg-raised text-fg shadow-soft" : "text-fg-3 hover:text-fg")} onClick={() => setMode(m)}>
                {label}
              </button>
            )}
          </For>
        </div>
        <Show when={p.ws} fallback={<span class="text-xs text-fg-3">In ~/.claude/skills, for every project. Make a project's skill from its workspace.</span>}>
          {(ws) => <WherePick value={where()} set={setWhere} ws={ws()} />}
        </Show>
      </div>
      <Show
        when={mode() === "write"}
        fallback={
          <>
            <textarea
              ref={(el) => queueMicrotask(() => el.focus())}
              class={cls(field, "min-h-20 resize-y py-2")}
              placeholder="What should the skill do? For example: release a new version, with the changelog and a tag"
              value={idea()}
              onInput={(e) => setIdea(e.currentTarget.value)}
              onKeyDown={(e) => e.key === "Enter" && (e.ctrlKey || e.metaKey) && idea().trim() && void ask()}
            />
            <div class="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="primary" disabled={!idea().trim()} loading={isBusy("create-skill")} onClick={ask}>
                <Bot size={13} /> {p.ws ? `Start Claude in ${p.ws.name}` : "Start Claude"}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => p.done()}>
                Cancel
              </Button>
              <span class="text-xs text-fg-3">{creator() ? `Uses /${creator()!.command}.` : "Claude reads the project and writes the SKILL.md."}</span>
            </div>
          </>
        }
      >
        <div class="flex flex-col gap-2">
          <label class="flex items-center gap-2">
            <span class="w-24 shrink-0 text-sm text-fg-3">Name</span>
            <span class="font-mono text-sm text-fg-3">/</span>
            <input ref={(el) => queueMicrotask(() => el.focus())} class={cls(field, "h-8 font-mono")} placeholder="release" value={name()} onInput={(e) => setName(slug(e.currentTarget.value))} />
          </label>
          <label class="flex items-center gap-2">
            <span class="w-24 shrink-0 text-sm text-fg-3">Description</span>
            <input class={cls(field, "h-8")} placeholder="What it does and when Claude should use it" value={description()} onInput={(e) => setDescription(e.currentTarget.value)} />
          </label>
          <textarea
            class={cls(field, "min-h-40 resize-y py-2 font-mono text-xs leading-relaxed")}
            spellcheck={false}
            placeholder={"The instructions Claude follows, in Markdown.\n\n1. Run the tests.\n2. ..."}
            value={text()}
            onInput={(e) => setText(e.currentTarget.value)}
          />
          <div class="flex gap-2">
            <Button size="sm" variant="primary" disabled={!name() || !description().trim()} loading={isBusy("create-skill")} onClick={create}>
              <Plus size={13} /> Create /{name() || "skill"}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => p.done()}>
              Cancel
            </Button>
          </div>
        </div>
      </Show>
    </div>
  );
}

/** The skills and slash commands Claude finds, grouped by where they come from, to run in a new agent.
 * With a workspace, the ones Claude has there; without, every skill, with each repo's own under its name. */
export function SkillList(p: { ws?: Workspace; compact?: boolean; lead?: JSX.Element }) {
  const [list, { refetch }] = safeResource(
    () => p.ws?.path ?? "*",
    (path) => getJSON<{ skills: Skill[] }>(path === "*" ? "/api/skills" : `/api/skills?path=${encodeURIComponent(path)}`),
  );
  const [q, setQ] = createSignal("");
  const [open, setOpen] = createSignal<string | null>(null);
  const [making, setMaking] = createSignal(false);
  const groups = createMemo(() => {
    const words = q().trim().toLowerCase();
    const by = new Map<string, Skill[]>();
    for (const s of list.latest?.skills ?? []) {
      if (words && !`${s.command} ${s.description}`.toLowerCase().includes(words)) continue;
      by.set(group(s), [...(by.get(group(s)) ?? []), s]);
    }
    return [...by.entries()].sort(([a], [b]) => rank(a, !!p.ws) - rank(b, !!p.ws) || a.localeCompare(b));
  });
  return (
    <div class="flex flex-col">
      <div class="mb-3 flex flex-wrap items-center gap-2">
        {p.lead}
        <Filter value={q()} set={setQ} class={p.compact ? "flex-1" : "flex-1 sm:max-w-xs"} />
        <IconButton label="Reload" onClick={() => refetch()}>
          <Refresh size={13} />
        </IconButton>
        <Button size="sm" variant={making() ? "ghost" : "secondary"} class={p.compact ? "" : "ml-auto"} onClick={() => setMaking(!making())}>
          <Plus size={13} /> {p.compact ? "New" : "New skill"}
        </Button>
      </div>
      <Show when={making()}>
        <NewSkill
          ws={p.ws}
          skills={list.latest?.skills ?? []}
          done={(opened) => {
            setMaking(false);
            if (!opened) return;
            refetch();
            setQ("");
            setOpen(opened);
          }}
        />
      </Show>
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
            <Empty icon={<Sparkles size={22} />} title={q() ? "No skill matches" : "No skills"} class="p-6">
              Make one with New skill, or put one in <code>.claude/skills/&lt;name&gt;/SKILL.md</code>.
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
                  </div>
                  <ul class="flex flex-col gap-0.5">
                    <For each={skills}>
                      {(s) => {
                        const id = `${group(s)}/${s.command}`;
                        return <SkillRow ws={p.ws} skill={s} compact={p.compact} reload={refetch} open={open() === id} toggle={() => setOpen(open() === id ? null : id)} />;
                      }}
                    </For>
                  </ul>
                </section>
              )}
            </For>
          </div>
        </Show>
      </Show>
    </div>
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
  return (
    <div class="p-2">
      <SkillList ws={p.ws} compact />
    </div>
  );
}

/** Every skill: your own and the plugins' run anywhere, a project's own runs in its repo. */
export function SkillsView() {
  return (
    <div class="mx-auto w-full max-w-4xl px-4 pb-24 pt-6 sm:px-8">
      <header class="mb-5">
        <h1 class="text-xl font-semibold tracking-[-0.02em] text-fg">Skills</h1>
        <p class="mt-0.5 text-fg-2">The skills and slash commands Claude has. Your own run anywhere. A project's own run in its repo.</p>
      </header>
      <SkillList />
    </div>
  );
}
