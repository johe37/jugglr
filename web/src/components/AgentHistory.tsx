import { For, Show, createMemo, createResource, createRoot, createSignal, onMount, type Accessor } from "solid-js";
import { getJSON, type PastSession, type Workspace } from "../api";
import { setAgentsView, setPanelTab, showPanel, togglePanel } from "../layout";
import { act, agentRoute, go, isBusy, openDiff, route, state, type DiffTarget } from "../store";
import { cls, fuzzyWords, modelName } from "../util";
import { PastConversation } from "./Conversation";
import { Branch, Copy, History, Play, Refresh, Search, X } from "./icons";
import { Ago, Button, IconButton, Spinner, StatusDot } from "./ui";

const label = (s: PastSession) => s.title ?? s.first_prompt ?? s.id;

type List = { data: Accessor<PastSession[] | undefined>; error: Accessor<unknown>; loading: Accessor<boolean>; reload: () => void };

/** One list per directory, shared by the panel and the session tabs, so a tab opens without a new fetch. */
const lists = new Map<string, List>();
function sessionsOf(path: string): List {
  let l = lists.get(path);
  if (!l) {
    l = createRoot(() => {
      const [r, { refetch }] = createResource(() => getJSON<{ sessions: PastSession[] }>(`/api/sessions?path=${encodeURIComponent(path)}`).then((x) => x.sessions));
      return { data: () => r.latest, error: () => r.error, loading: () => r.loading, reload: () => void refetch() };
    });
    lists.set(path, l);
  }
  return l;
}

export function showAgentHistory() {
  if (!showPanel()) togglePanel();
  setPanelTab("agents");
  setAgentsView("sessions");
}

const target = (ws: Workspace, s: PastSession): DiffTarget => ({ workspace: ws.name, path: ws.path, file: null, title: label(s), kind: "session", session: s.id });

/** The side panel's list of the Claude sessions that ran in the workspace, newest first. */
export function AgentHistory(p: { ws: Workspace }) {
  const list = createMemo(() => sessionsOf(p.ws.path));
  // The list may be old: a session can have ended since it was fetched.
  onMount(() => list().data() && list().reload());
  const [q, setQ] = createSignal("");
  const shown = createMemo(() => {
    const all = list().data() ?? [];
    const query = q().trim();
    if (!query) return all;
    return all
      .map((s) => ({ s, score: fuzzyWords(query, [label(s), s.first_prompt, s.last_prompt, s.branch].filter(Boolean).join(" ")) }))
      .filter((x) => x.score !== null)
      .sort((a, b) => b.score! - a.score!)
      .map((x) => x.s);
  });
  const open = () => {
    const r = route();
    return r.view === "workspace" && r.name === p.ws.name ? r.window : null;
  };
  return (
    <section class="flex min-h-0 flex-col p-3">
      <div class="mb-2 flex items-center gap-2">
        <label class="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-lg border border-line-strong bg-raised px-2 focus-within:border-accent/60">
          <Search size={12} class="shrink-0 text-fg-3" />
          <input
            value={q()}
            onInput={(e) => setQ(e.currentTarget.value)}
            onKeyDown={(e) => e.key === "Escape" && (setQ(""), e.currentTarget.blur())}
            placeholder={list().data() ? `Filter ${list().data()!.length} sessions` : "Filter sessions"}
            class="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-fg-3"
          />
        </label>
        <IconButton label="Look again" class="size-7 shrink-0" onClick={() => list().reload()}>
          <Show when={list().loading()} fallback={<Refresh size={13} />}>
            <Spinner size={11} />
          </Show>
        </IconButton>
      </div>
      <Show when={list().error()}>
        <div class="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">{(list().error() as Error).message}</div>
      </Show>
      <Show when={!list().data() && list().loading()}>
        <div class="flex flex-col gap-2">{[0, 1, 2, 3].map(() => <div class="skeleton h-12" />)}</div>
      </Show>
      <Show when={list().data() && !shown().length}>
        <div class="px-2 py-6 text-center text-sm text-fg-3">{q().trim() ? "Nothing matches." : "No Claude session has run here yet."}</div>
      </Show>
      <For each={shown()}>
        {(s) => (
          <button
            onClick={() => openDiff(target(p.ws, s), true)}
            onDblClick={() => openDiff(target(p.ws, s))}
            title={`${s.first_prompt ?? label(s)}\nDouble-click keeps the tab open`}
            class={cls("block w-full rounded-lg px-2 py-1.5 text-left transition-colors", open() === `diff:session:${s.id}` ? "bg-hover ring-1 ring-inset ring-line-strong" : "hover:bg-hover/60")}
          >
            <div class="flex items-center gap-2">
              <span class="min-w-0 flex-1 truncate text-base text-fg">{label(s)}</span>
              <Show when={state.agents.find((a) => a.key === s.agent)}>
                {(a) => <StatusDot status={a().status} />}
              </Show>
              <Ago ts={s.modified} class="shrink-0 text-sm tabular-nums text-fg-3" />
            </div>
            <div class="mt-0.5 flex min-w-0 items-center gap-2 text-sm text-fg-3">
              <Show when={s.branch}>
                <span class="inline-flex min-w-0 max-w-[50%] items-center gap-1">
                  <Branch size={11} class="shrink-0" />
                  <span class="truncate">{s.branch}</span>
                </span>
              </Show>
              <span class="shrink-0">
                {s.turns} prompt{s.turns === 1 ? "" : "s"}
              </span>
              <Show when={s.cwd !== p.ws.path}>
                <span class="truncate font-mono text-xs">{s.cwd.slice(p.ws.path.length + 1)}</span>
              </Show>
            </div>
          </button>
        )}
      </For>
    </section>
  );
}

/** An earlier session in a tab of its workspace: read it, then resume or fork it. */
export function SessionPane(p: { target: DiffTarget; onClose: () => void }) {
  const list = createMemo(() => sessionsOf(p.target.path));
  const s = createMemo(() => list().data()?.find((x) => x.id === p.target.session));
  const live = () => {
    const key = s()?.agent;
    return key ? state.agents.find((a) => a.key === key) : undefined;
  };
  const resume = (fork: boolean) =>
    void act({ type: "resume_session", path: p.target.path, session: p.target.session!, fork }, { key: `resume:${p.target.session}:${fork}` }).then(
      (r) => r.ok && r.workspace && r.window && go({ view: "workspace", name: r.workspace, window: r.window }),
    );
  return (
    <div class="flex h-full min-h-0 flex-col bg-bg">
      <header class="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-5 py-2.5">
        <History size={16} class="shrink-0 text-fg-3" />
        <div class="min-w-0 flex-1">
          <h2 class="truncate text-base font-medium text-fg" title={s()?.first_prompt ?? p.target.title}>
            {s() ? label(s()!) : p.target.title}
          </h2>
          <Show when={s()}>
            {(x) => (
              <div class="flex flex-wrap items-center gap-x-2 text-sm text-fg-3">
                <Show when={x().branch}>
                  <span class="inline-flex items-center gap-1">
                    <Branch size={11} /> {x().branch}
                  </span>
                </Show>
                <Show when={modelName(x().model)}>
                  <span>· {modelName(x().model)}</span>
                </Show>
                <span>
                  · {x().turns} prompt{x().turns === 1 ? "" : "s"}
                </span>
                <Show when={x().started}>
                  <span>· started {new Date(x().started!).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</span>
                </Show>
              </div>
            )}
          </Show>
        </div>
        <Show when={s()}>
          <Show
            when={live()}
            fallback={
              <Button size="sm" variant="primary" loading={isBusy(`resume:${p.target.session}:false`)} onClick={() => resume(false)} title={`Continue this session in a new window. New messages go into this session. Runs claude --resume ${p.target.session}`}>
                <Play size={12} /> Resume
              </Button>
            }
          >
            {(a) => (
              <Button size="sm" variant="primary" onClick={() => go(agentRoute(a()))} title="This session still runs">
                Open the agent
              </Button>
            )}
          </Show>
          <Button size="sm" variant="ghost" loading={isBusy(`resume:${p.target.session}:true`)} onClick={() => resume(true)} title="Start a new session with a copy of this conversation, to try another way. This session stays as it is. Both work in the same files.">
            <Copy size={12} /> Fork
          </Button>
        </Show>
        <IconButton label="Close (Esc)" onClick={p.onClose}>
          <X size={16} />
        </IconButton>
      </header>
      <div class="min-h-0 flex-1">
        <Show when={s() || !list().data()} fallback={<div class="py-16 text-center text-sm text-fg-3">This session is gone.</div>}>
          <PastConversation owner={{ key: `past:${p.target.session}`, name: p.target.workspace, path: p.target.path, workspace: p.target.workspace }} path={p.target.path} session={p.target.session!} />
        </Show>
      </div>
    </div>
  );
}

