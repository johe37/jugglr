import { type JSX, For, Show, createMemo, createRoot, createSignal, onCleanup } from "solid-js";
import { Dynamic } from "solid-js/web";
import type { Agent, ClosedWorkspace, Status, UsageWindow, Win, Workspace } from "../api";
import { act, agentRoute, chatWorkspace, readStored, writeStored, closeChat, closeDiff, pinDiff, diffId, diffLabel, diffTabs, closeWindow, closeWorkspace, connection, creating, go, href, now, isBusy, newChat, openPalette, reopen, route, setComposer, setPrefix, setSettingsOpen, state, store, type Route } from "../store";
import { setSidebarNav, showFiveHour, showTokens, showWeekly, sidebarHidden, sidebarNav, tabsMode, toggleSidebarHidden, type SidebarItem } from "../settings";
import { MenuItem, Popup } from "./Commits";
import { alive, keyText, cls, tokens, until, worst } from "../util";
import { Bot, Branch, Chart, Chat, Check, ChevronDown, diffIcon, Cog, Folder, Globe, History, Keyboard, PanelLeft, Plus, Puzzle, Refresh, Search, Sparkles, Clock, Workspaces, X } from "./icons";
import { RAIL_WIDTH, moveSection, navFloat, navWidth, pickSection, section, sectionOrder, setPeek, setSidebarSlot, stored, toggleNav, workspaceRoute, type Section } from "../layout";
import { desktop } from "../keymap";
import { runsNeedingYou, view as runView, type RunState } from "../schedule";
import { pipelineStatus, railItems, troubled } from "../plugins";
import { IconButton, Kbd, RailBadge, RailMark, Spinner, StatusDot, WindowIcon, kindIcon, SectionTitle, Ago, railItem, Resizer } from "./ui";

/** The desktop app and an installed web app have no reload button of their own. */
const chromeless = desktop || matchMedia("(display-mode: standalone)").matches;

const [showClosed, setShowClosed] = stored("show-closed", false);
const toggleClosed = () => setShowClosed(!showClosed());
const [workspacesOpen, setWorkspacesOpen] = stored("nav-workspaces-open", true);
const [chatsOpen, setChatsOpen] = stored("nav-chats-open", true);
const [othersOpen, setOthersOpen] = stored("nav-others-open", true);
const [scheduledOpen, setScheduledOpen] = stored("nav-scheduled-open", true);
// Scheduled runs whose agent's window is still open; the closed ones stay in the Scheduled view.
const openRuns = () => state.schedules.runs.filter((r) => r.open).map((r) => ({ run: r, v: runView(r) }));
const runAgents = () => openRuns().flatMap((x) => (x.v.agent ? [x.v.agent] : []));
// Claude sessions started outside jugglr, in another tmux pane or terminal.
const otherAgents = () => {
  const scheduled = new Set(state.schedules.runs.map((r) => r.agent).filter(Boolean));
  return state.agents.filter((a) => !a.workspace && alive(a.status) && !scheduled.has(a.key));
};

function storedSet(key: string) {
  const list = (() => {
    try {
      const v = JSON.parse(readStored(key) ?? "[]");
      return Array.isArray(v) ? (v as string[]) : [];
    } catch {
      return [];
    }
  })();
  const [get, set] = createSignal(new Set(list));
  const toggle = (name: string) => {
    const next = new Set(get());
    if (!next.delete(name)) next.add(name);
    set(next);
    writeStored(key, JSON.stringify([...next]));
  };
  return [get, toggle] as const;
}

// The tree starts collapsed next to tabs, and open when it is the only way to pick a window.
const [expanded, toggleExpanded] = storedSet("nav-expanded");
const [collapsed, toggleCollapsed] = storedSet("nav-collapsed");
const isExpanded = (name: string) => (tabsMode() === "tree" ? !collapsed().has(name) : expanded().has(name));
const toggleTree = (name: string) => (tabsMode() === "tree" ? toggleCollapsed(name) : toggleExpanded(name));

function NavItem(p: { to: Parameters<typeof href>[0]; icon: any; label: string; count?: number; tone?: "waiting" | "danger"; active: boolean; onNavigate?: () => void }) {
  const badge = (c: string) => (
    <span class={cls("min-w-5 rounded-full px-1.5 text-center text-xs font-semibold tabular-nums leading-5", c, p.tone === "waiting" ? "bg-waiting text-waiting-fg" : p.tone === "danger" ? "bg-danger text-white" : "bg-hover text-fg-2")}>{p.count}</span>
  );
  if (sidebarNav() === "icons")
    return (
      <a
        href={href(p.to)}
        onClick={() => p.onNavigate?.()}
        title={p.label}
        aria-label={p.label}
        aria-current={p.active ? "page" : undefined}
        class={cls(
          "flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg px-2 transition-colors",
          p.active ? "bg-hover text-fg" : "text-fg-3 hover:bg-hover/70 hover:text-fg",
        )}
      >
        {p.icon}
        <Show when={p.count}>{badge("")}</Show>
      </a>
    );
  return (
    <a
      href={href(p.to)}
      onClick={() => p.onNavigate?.()}
      class={cls(
        "flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-base font-medium transition-colors",
        p.active ? "bg-hover text-fg" : "text-fg-2 hover:bg-hover/70 hover:text-fg",
      )}
    >
      <span class={cls(p.active ? "text-fg" : "text-fg-3")}>{p.icon}</span>
      {p.label}
      <Show when={p.count}>{badge("ml-auto")}</Show>
    </a>
  );
}

// A folded group still shows its worst status, so a waiting agent is not missed.
function GroupHeader(p: { title: string; count: number; open: boolean; onToggle: () => void; agents: Agent[]; addLabel?: string; onAdd?: () => void; class?: string }) {
  const waiting = () => p.agents.filter((a) => a.status === "waiting").length;
  return (
    <div class={cls("flex items-center gap-2 pb-1 pl-2.5 pr-1", p.class)}>
      <SectionTitle as="div" class="min-w-0 flex-1" count={p.open ? undefined : p.count} open={p.open} onToggle={p.onToggle}>
        {p.title}
      </SectionTitle>
      <Show when={!p.open}>
        <Show when={waiting()} fallback={<StatusDot status={worst(p.agents)} size={7} />}>
          <span class="rounded-full bg-waiting px-1.5 text-xs font-semibold leading-[18px] text-waiting-fg">{waiting()}</span>
        </Show>
      </Show>
      <Show when={p.onAdd}>
        <button class="grid size-5 place-items-center rounded text-fg-3 hover:bg-hover hover:text-fg" onClick={p.onAdd} title={p.addLabel}>
          <Plus size={14} />
        </button>
      </Show>
    </div>
  );
}

function Meter(p: { label: string; w: UsageWindow }) {
  const tone = () => (p.w.used >= 90 ? "var(--danger)" : p.w.used >= 70 ? "var(--waiting)" : "var(--fg-3)");
  return (
    <div class="flex flex-col gap-1" title={`${p.label}: ${p.w.used.toFixed(0)}% used, resets in ${until(p.w.resets_at, now())}`}>
      <div class="flex items-baseline justify-between text-xs text-fg-3">
        <span>{p.label}</span>
        <span class="tabular-nums">
          {p.w.used.toFixed(0)}% · {until(p.w.resets_at, now())}
        </span>
      </div>
      <div class="h-1 overflow-hidden rounded-full bg-hover">
        <div class="h-full rounded-full transition-[width] duration-500" style={{ width: `${Math.min(100, p.w.used)}%`, background: tone() }} />
      </div>
      <Show when={showTokens() && p.w.tokens}>
        {(t) => (
          <div
            class="text-xs text-fg-3 tabular-nums"
            title={`Input ${t().input.toLocaleString()}\nOutput ${t().output.toLocaleString()}\nCache write ${t().cache_write.toLocaleString()}\nCache read ${t().cache_read.toLocaleString()}`}
          >
            in {tokens(t().input + t().cache_write)} · out {tokens(t().output)} · cache {tokens(t().cache_read)}
          </div>
        )}
      </Show>
    </div>
  );
}

const HIDEABLE: [SidebarItem, string][] = [
  ["new", "New button"],
  ["workspaces", "Workspaces"],
  ["agents", "Agents"],
  ["skills", "Skills"],
  ["scheduled", "Scheduled"],
  ["servers", "Dev servers"],
  ["insights", "Insights"],
  ["shortcuts", "Shortcuts button"],
];

function SidebarMenu(p: { at: { x: number; y: number }; onClose: () => void; rail?: boolean }) {
  const check = (on: boolean) => <Check size={13} class={on ? "" : "invisible"} />;
  return (
    <Popup at={p.at} onClose={p.onClose} class="min-w-[12rem]">
      <div role="menu">
        <div class="px-2.5 pb-1 pt-1.5 text-xs font-medium text-fg-3">Show in the sidebar</div>
        <For each={[...HIDEABLE, ...railItems().map((x) => [x.id as SidebarItem, x.label] as [SidebarItem, string])].filter(([k]) => (p.rail || (k !== "workspaces" && k !== "new")))}>
          {([k, label]) => <MenuItem icon={check(!sidebarHidden(k))} label={label} run={() => toggleSidebarHidden(k)} close={p.onClose} />}
        </For>
        <Show when={!p.rail}>
          <div class="my-1 h-px bg-line" />
          <MenuItem icon={check(sidebarNav() === "icons")} label="Views as icons" run={() => setSidebarNav(sidebarNav() === "icons" ? "list" : "icons")} close={p.onClose} />
        </Show>
      </div>
    </Popup>
  );
}

type ClosedRow = { kind: "workspace"; c: ClosedWorkspace; ts: number } | { kind: "chat"; a: Agent; ts: number };

const { workspaces, nesting, chats, closedItems, workspaceAgents, chatAgents } = createRoot(() => {
  const workspaces = createMemo(() => state.workspaces.filter((w) => w.path !== state.chat_dir).sort((a, b) => a.name.localeCompare(b.name)));
  // A worktree branch sits under the workspace where its base is checked out. Only one level deep,
  // so a chain or a loop of bases still shows every workspace.
  const nesting = createMemo(() => {
    const byName = new Map(workspaces().map((w) => [w.name, w]));
    const roots: Workspace[] = [];
    const kids = new Map<string, Workspace[]>();
    for (const w of workspaces()) {
      const p = w.parent ? byName.get(w.parent) : undefined;
      if (p && !(p.parent && byName.has(p.parent))) kids.set(p.name, [...(kids.get(p.name) ?? []), w]);
      else roots.push(w);
    }
    return { roots, kids };
  });
  // The same wrapper for the same store object, so <For> keeps its rows when a list is rebuilt,
  // as it is on any agent's status change.
  const chatRows = new WeakMap<Win, { ws: Workspace; win: Win }>();
  const chats = createMemo(() => {
    const ws = chatWorkspace();
    if (!ws) return [];
    return ws.windows
      .filter((w) => w.kind === "agent")
      .map((win) => {
        let row = chatRows.get(win);
        if (row?.ws !== ws) chatRows.set(win, (row = { ws, win }));
        return row;
      });
  });
  // Closing the last chat closes the chats workspace too; its chats show under Chats instead.
  const closed = createMemo(() => state.closed.filter((c) => c.path !== state.chat_dir));
  const closedChats = createMemo(() =>
    state.agents.filter((a) => a.id && !a.workspace && !alive(a.status) && a.path === state.chat_dir),
  );
  const closedRows = new WeakMap<object, ClosedRow>();
  const closedRow = (row: ClosedRow) => {
    const src = row.kind === "workspace" ? row.c : row.a;
    const kept = closedRows.get(src);
    if (kept?.ts === row.ts) return kept;
    closedRows.set(src, row);
    return row;
  };
  const closedItems = createMemo(() =>
    [
      ...closed().map((c) => closedRow({ kind: "workspace", c, ts: c.closed_at })),
      ...closedChats().map((a) => closedRow({ kind: "chat", a, ts: a.timestamp })),
    ].sort((x, y) => y.ts - x.ts),
  );
  const workspaceAgents = createMemo(() => workspaces().flatMap((w) => store.byWorkspace().get(w.name) ?? []));
  const chatAgents = createMemo(() => chats().flatMap(({ win }) => store.agentsByKey().get(win.agent ?? "") ?? []));
  return { workspaces, nesting, chats, closedItems, workspaceAgents, chatAgents };
});

const active = (name: string) => {
  const x = route();
  return x.view === "workspace" && x.name === name;
};

function WorkspaceList(p: { onNavigate?: () => void }) {
  const r = route;
  return (
    <For each={nesting().roots} fallback={<div class="px-2.5 py-2 text-sm text-fg-3">No workspaces open. Press <Kbd>o</Kbd> to open one.</div>}>
      {function item(w: Workspace): JSX.Element {
        const agents = () => store.byWorkspace().get(w.name) ?? [];
        const waiting = () => agents().filter((a) => a.status === "waiting").length;
        const tree = () => tabsMode() !== "tabs" && w.windows.length > (tabsMode() === "tree" ? 0 : 1);
        const open = () => isExpanded(w.name);
        const kids = () => nesting().kids.get(w.name) ?? [];
        const nested = () => !!w.parent && !!nesting().kids.get(w.parent)?.includes(w);
        return (
          <div>
            <div
              data-juggle
              class={cls(
                "group flex items-center gap-2.5 rounded-lg pl-2.5 pr-1 transition-colors",
                active(w.name) ? "bg-hover" : "hover:bg-hover/70",
              )}
            >
              <Show when={tree()} fallback={<span class="grid size-[15px] shrink-0 place-items-center"><StatusDot status={worst(agents())} size={7} /></span>}>
                <button
                  class="group/tree grid size-[15px] shrink-0 place-items-center rounded text-fg-3 hover:text-fg"
                  onClick={() => toggleTree(w.name)}
                  aria-expanded={open()}
                  aria-label={`${open() ? "Collapse" : "Expand"} ${w.name}`}
                >
                  {/* The chevron takes the dot's place on hover, so the names line up with the views above. */}
                  <StatusDot status={worst(agents())} size={7} class="group-hover:hidden group-focus-visible/tree:hidden" />
                  <ChevronDown size={12} class={cls("hidden transition-transform group-hover:block group-focus-visible/tree:block", !open() && "-rotate-90")} />
                </button>
              </Show>
              <a
                href={href({ view: "workspace", name: w.name, window: null })}
                onClick={(e) => {
                  e.preventDefault();
                  p.onNavigate?.();
                  go({ view: "workspace", name: w.name, window: null });
                }}
                aria-current={active(w.name) ? "page" : undefined}
                class="flex min-w-0 flex-1 items-center gap-2.5 py-1.5"
              >
                <div class="min-w-0 flex-1">
                  <div class={cls("truncate text-base font-medium", active(w.name) ? "text-fg" : "text-fg-2 group-hover:text-fg")}>{w.name}</div>
                  <Show when={w.git?.branch}>
                    <div class="truncate text-xs text-fg-3">
                      {w.git!.branch}
                      <Show when={w.git!.base && !nested()}>
                        <span> ← {w.git!.base}</span>
                      </Show>
                      <Show when={w.git!.base && w.git!.base_ahead}>
                        <span class="text-accent" title={`${w.git!.base_ahead} commit${w.git!.base_ahead === 1 ? "" : "s"} to merge into ${w.git!.base}`}>
                          {" "}
                          ↑{w.git!.base_ahead}
                        </span>
                      </Show>
                      <Show when={w.git!.dirty}>
                        <span class="text-waiting"> · {w.git!.dirty}</span>
                      </Show>
                    </div>
                  </Show>
                </div>
                <Show when={pipelineStatus(w)}>
                  {(st) => (
                    <span class="grid w-3.5 shrink-0 place-items-center text-xs font-bold" title={`Pipeline: ${st()}`}>
                      <Show when={st() === "running" || st() === "pending"} fallback={<span class={st() === "success" ? "text-idle" : st() === "failed" ? "text-danger" : "text-fg-3"}>{st() === "success" ? "✓" : st() === "failed" ? "✗" : "–"}</span>}>
                        <Spinner size={10} />
                      </Show>
                    </span>
                  )}
                </Show>
                <Show when={waiting()}>
                  <span class="rounded-full bg-waiting px-1.5 text-xs font-semibold leading-[18px] text-waiting-fg group-hover:hidden group-focus-within:hidden">{waiting()}</span>
                </Show>
              </a>
              <button
                class="hidden size-5 shrink-0 place-items-center rounded text-fg-3 hover:bg-hover hover:text-danger group-hover:grid group-focus-within:grid"
                onClick={() => closeWorkspace(w)}
                aria-label={`Close workspace ${w.name}`}
                title="Close workspace"
              >
                <X size={12} />
              </button>
            </div>
            <Show when={tree() && open()}>
              <div class="mb-1 ml-[17px] flex flex-col gap-px border-l border-line pl-1.5">
                <For each={w.windows}>
                  {(win) => {
                    const a = () => (win.agent ? store.agentsByKey().get(win.agent) : undefined);
                    const on = () => {
                      const x = r();
                      return x.view === "workspace" && x.name === w.name && x.window === win.id;
                    };
                    return (
                      <div
                        class={cls(
                          "group/win flex h-7 items-center rounded-md pr-1 text-sm transition-colors",
                          on() ? "bg-hover text-fg" : "text-fg-2 hover:bg-hover/70 hover:text-fg",
                        )}
                      >
                        <a
                          href={href({ view: "workspace", name: w.name, window: win.id })}
                          onClick={(e) => {
                            e.preventDefault();
                            p.onNavigate?.();
                            go({ view: "workspace", name: w.name, window: win.id });
                          }}
                          onAuxClick={(e) => {
                            if (e.button !== 1) return;
                            e.preventDefault();
                            closeWindow(w, win);
                          }}
                          title={win.command}
                          aria-current={on() ? "page" : undefined}
                          class="flex h-full min-w-0 flex-1 items-center gap-2 pl-2 pr-1"
                        >
                          <WindowIcon status={a()?.status} icon={kindIcon(win, 13)} size={13} active={on()} />
                          <span class="min-w-0 flex-1 truncate">{a()?.title ?? win.running ?? win.name}</span>
                        </a>
                        <button
                          class="hidden size-5 shrink-0 place-items-center rounded text-fg-3 hover:bg-hover hover:text-danger group-hover/win:grid group-focus-within/win:grid"
                          onClick={() => closeWindow(w, win)}
                          aria-label={`Close window ${a()?.title ?? win.running ?? win.name}`}
                          title="Close window"
                        >
                          <X size={12} />
                        </button>
                      </div>
                    );
                  }}
                </For>
                <For each={diffTabs()[w.name] ?? []}>
                  {(d) => {
                    const id = diffId(d);
                    const on = () => {
                      const x = r();
                      return x.view === "workspace" && x.name === w.name && x.window === id;
                    };
                    return (
                      <div class={cls("group/win flex h-7 items-center rounded-md pr-1 text-sm transition-colors", on() ? "bg-hover text-fg" : "text-fg-2 hover:bg-hover/70 hover:text-fg")}>
                        <a
                          href={href({ view: "workspace", name: w.name, window: id })}
                          onClick={(e) => {
                            e.preventDefault();
                            p.onNavigate?.();
                            go({ view: "workspace", name: w.name, window: id });
                          }}
                          onDblClick={() => pinDiff(w.name, id)}
                          onAuxClick={(e) => {
                            if (e.button !== 1) return;
                            e.preventDefault();
                            closeDiff(w.name, id);
                          }}
                          title={d.title}
                          aria-current={on() ? "page" : undefined}
                          class="flex h-full min-w-0 flex-1 items-center gap-2 pl-2 pr-1"
                        >
                          <Dynamic component={diffIcon(d)} size={13} class={cls("shrink-0", on() ? "text-accent" : "text-fg-3")} />
                          <span class={cls("min-w-0 flex-1 truncate", d.preview && "italic")}>{diffLabel(d)}</span>
                        </a>
                        <button
                          class="hidden size-5 shrink-0 place-items-center rounded text-fg-3 hover:bg-hover hover:text-danger group-hover/win:grid group-focus-within/win:grid"
                          onClick={() => closeDiff(w.name, id)}
                          aria-label="Close diff"
                          title="Close diff"
                        >
                          <X size={12} />
                        </button>
                      </div>
                    );
                  }}
                </For>
              </div>
            </Show>
            <Show when={kids().length || creating()[w.name]}>
              <div class="mb-1 ml-[17px] flex flex-col gap-px border-l border-line pl-1.5">
                <For each={kids()}>{item}</For>
                <Show when={creating()[w.name]?.branch}>
                  {(branch) => (
                    <div class="flex h-8 animate-fade-in items-center gap-2 pl-2.5 text-sm text-fg-3" title={`Making ${branch()} from ${w.git?.branch ?? w.name} in a new worktree`}>
                      <Spinner size={11} />
                      <Branch size={12} />
                      <span class="truncate">Creating {branch()}…</span>
                    </div>
                  )}
                </Show>
              </div>
            </Show>
          </div>
        );
      }}
    </For>
  );
}

function OtherAgents(p: { onNavigate?: () => void }) {
  return (
    <For each={otherAgents()}>
      {(a) => {
        const to = () => agentRoute(a);
        const on = () => {
          const x = route();
          return x.view === "agent" && x.key === a.key;
        };
        return (
          <a
            href={href(to())}
            onClick={(e) => {
              e.preventDefault();
              p.onNavigate?.();
              go(to());
            }}
            aria-current={on() ? "page" : undefined}
            title={`${a.title}\n${a.short_path}`}
            class={cls("group flex items-center gap-2.5 rounded-lg py-1.5 pl-2.5 pr-2 transition-colors", on() ? "bg-hover" : "hover:bg-hover/70")}
          >
            <span class="grid size-[15px] shrink-0 place-items-center">
              <StatusDot status={a.status} size={7} />
            </span>
            <div class="min-w-0 flex-1">
              <div class={cls("truncate text-base", on() ? "text-fg" : "text-fg-2 group-hover:text-fg")}>{a.title}</div>
              <div class="truncate text-xs text-fg-3">
                {a.name}
                <Show when={a.branch}> · {a.branch}</Show>
              </div>
            </div>
            <Show when={a.status === "waiting"}>
              <span class="rounded-full bg-waiting px-1.5 text-xs font-semibold leading-[18px] text-waiting-fg">1</span>
            </Show>
          </a>
        );
      }}
    </For>
  );
}

const RUN_STATUS: Record<RunState, Status> = { working: "working", waiting: "waiting", done: "idle", failed: "waiting", closed: "ended" };

function ScheduledList(p: { onNavigate?: () => void }) {
  return (
    <For each={openRuns()}>
      {(x) => {
        const to = (): Route => (x.v.agent ? agentRoute(x.v.agent) : { view: "scheduled" });
        const on = () => {
          const r = route();
          return x.v.agent ? r.view === "agent" && r.key === x.v.agent.key : false;
        };
        const title = () => x.run.prompt.split("\n")[0] ?? "";
        return (
          <a
            href={href(to())}
            onClick={(e) => {
              e.preventDefault();
              p.onNavigate?.();
              go(to());
            }}
            aria-current={on() ? "page" : undefined}
            title={x.run.prompt}
            class={cls("group flex items-center gap-2.5 rounded-lg py-1.5 pl-2.5 pr-2 transition-colors", on() ? "bg-hover" : "hover:bg-hover/70")}
          >
            <span class="grid size-[15px] shrink-0 place-items-center">
              <StatusDot status={RUN_STATUS[x.v.state]} size={7} />
            </span>
            <div class="min-w-0 flex-1">
              <div class={cls("truncate text-base", on() ? "text-fg" : "text-fg-2 group-hover:text-fg")}>{title()}</div>
              <div class="truncate text-xs text-fg-3">
                <Ago ts={x.run.started} suffix />
              </div>
            </div>
            <Show when={x.v.state === "waiting"}>
              <span class="rounded-full bg-waiting px-1.5 text-xs font-semibold leading-[18px] text-waiting-fg">1</span>
            </Show>
          </a>
        );
      }}
    </For>
  );
}

function ChatList(p: { onNavigate?: () => void }) {
  const r = route;
  return (
    <For each={chats()} fallback={<div class="px-2.5 py-1.5 text-sm text-fg-3">No chats. Press <Kbd>Shift c</Kbd> to start one.</div>}>
      {({ ws, win }) => {
        const a = () => (win.agent ? store.agentsByKey().get(win.agent) : undefined);
        const on = () => {
          const x = r();
          return x.view === "workspace" && x.name === ws.name && x.window === win.id;
        };
        return (
          <div class={cls("group flex items-center rounded-lg pr-1 transition-colors", on() ? "bg-hover" : "hover:bg-hover/70")}>
            <a
              href={href({ view: "workspace", name: ws.name, window: win.id })}
              onClick={(e) => {
                e.preventDefault();
                p.onNavigate?.();
                go({ view: "workspace", name: ws.name, window: win.id });
              }}
              aria-current={on() ? "page" : undefined}
              class="flex min-w-0 flex-1 items-center gap-2.5 py-1.5 pl-2.5 pr-1"
            >
              <span class="grid size-[15px] shrink-0 place-items-center">
                <WindowIcon status={a()?.status} icon={<Chat size={13} />} size={13} active={on()} />
              </span>
              <div class="min-w-0 flex-1">
                <div class={cls("truncate text-base", on() ? "text-fg" : "text-fg-2 group-hover:text-fg")}>{a()?.title ?? win.name}</div>
                <Show when={a()}>
                  <div class="truncate text-xs text-fg-3"><Ago ts={a()!.timestamp} suffix /></div>
                </Show>
              </div>
            </a>
            <button
              class="hidden size-5 shrink-0 place-items-center rounded text-fg-3 hover:bg-hover hover:text-danger group-hover:grid group-focus-within:grid"
              onClick={() => closeChat(ws, win)}
              aria-label={`Close chat ${a()?.title ?? win.name}`}
              title="Close chat"
            >
              <X size={12} />
            </button>
          </div>
        );
      }}
    </For>
  );
}

function ClosedList(p: { items: ClosedRow[]; onNavigate?: () => void }) {
  const resume = (a: Agent) => {
    p.onNavigate?.();
    void act({ type: "resume", agent: a.key }, { key: `resume:${a.key}` }).then((r) => r.ok && r.workspace && r.window && go({ view: "workspace", name: r.workspace, window: r.window }));
  };
  return (
    <For each={p.items}>
      {(item) =>
        item.kind === "workspace" ? (
          <div class="group flex items-center gap-1 rounded-lg hover:bg-hover/70">
            <button
              class="flex min-w-0 flex-1 items-center gap-2.5 px-2.5 py-1.5 text-left"
              title={`Open ${item.c.short_path} again with ${item.c.windows.length} window${item.c.windows.length === 1 ? "" : "s"}${item.c.windows.some((w) => w.resume) ? "; its agents resume" : ""}`}
              disabled={isBusy(`reopen:${item.c.id}`)}
              onClick={() => {
                p.onNavigate?.();
                void reopen(item.c.id);
              }}
            >
              <span class="grid size-[15px] shrink-0 place-items-center">
                <Show when={isBusy(`reopen:${item.c.id}`)} fallback={<Folder size={13} class="text-fg-3" />}>
                  <Spinner size={13} />
                </Show>
              </span>
              <div class="min-w-0 flex-1">
                <div class="truncate text-base text-fg-2 group-hover:text-fg">{item.c.name}</div>
                <div class="truncate text-xs text-fg-3">
                  {item.c.windows.length} window{item.c.windows.length === 1 ? "" : "s"} · <Ago ts={item.c.closed_at} suffix />
                </div>
              </div>
            </button>
            <button
              class="mr-1 grid size-5 shrink-0 place-items-center rounded text-fg-3 opacity-0 hover:bg-hover hover:text-fg group-hover:opacity-100"
              onClick={() => act({ type: "forget_closed", id: item.c.id }, { quiet: true })}
              aria-label={`Remove ${item.c.name} from the list`}
              title="Remove from the list"
            >
              <X size={12} />
            </button>
          </div>
        ) : (
          <button
            class="group flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left hover:bg-hover/70"
            title="Resume this chat"
            disabled={isBusy(`resume:${item.a.key}`)}
            onClick={() => resume(item.a)}
          >
            <span class="grid size-[15px] shrink-0 place-items-center">
              <Show when={isBusy(`resume:${item.a.key}`)} fallback={<Chat size={13} class="text-fg-3" />}>
                <Spinner size={13} />
              </Show>
            </span>
            <div class="min-w-0 flex-1">
              <div class="truncate text-base text-fg-2 group-hover:text-fg">{item.a.title}</div>
              <div class="truncate text-xs text-fg-3"><Ago ts={item.a.timestamp} suffix /></div>
            </div>
          </button>
        )
      }
    </For>
  );
}

function useJuggle() {
  // A new query string per click restarts the animation; the same URL would resume mid-loop.
  const [juggle, setJuggle] = createSignal(0);
  let timer: number | undefined;
  const start = () => {
    setJuggle((n) => n + 1);
    clearTimeout(timer);
    timer = window.setTimeout(() => setJuggle(0), 2400);
  };
  onCleanup(() => clearTimeout(timer));
  return [() => (juggle() ? `/logo-juggling.webp?${juggle()}` : "/logo.png"), start] as const;
}

/** With rail, the icon rail beside it holds the logo, the pages and the buttons. */
export function Sidebar(p: { onNavigate?: () => void; rail?: boolean }) {
  const r = route;
  const [menu, setMenu] = createSignal<{ x: number; y: number } | null>(null);
  const openMenu = (e: MouseEvent) => (e.preventDefault(), setMenu({ x: e.clientX, y: e.clientY }));
  const [logo, startJuggle] = useJuggle();
  return (
    <div class="flex h-full w-full flex-col">
      <Show when={!p.rail}>
      <div class="flex items-center gap-1 px-4 pb-2 pt-4">
        <button type="button" onClick={startJuggle} class="mr-auto flex min-w-0 items-center gap-2.5 rounded-lg" aria-label="Juggle">
          <img src={logo()} alt="" class="size-10 shrink-0" />
          <span class="truncate text-lg font-semibold tracking-[-0.01em] text-fg">jugglr</span>
        </button>
        <Show when={connection() !== "live"}>
          <span
            class={cls(
              "flex h-5 shrink-0 items-center gap-1.5 rounded-full px-2 text-xs font-medium",
              connection() === "connecting" ? "bg-waiting-soft text-waiting" : "bg-danger-soft text-danger",
            )}
            title={connection() === "connecting" ? "Connecting" : "Offline: reconnecting"}
          >
            <span class="relative flex size-2">
              <span class="absolute inset-0 animate-ping rounded-full bg-current opacity-60" />
              <span class="relative size-2 rounded-full bg-current" />
            </span>
            {connection() === "connecting" ? "Connecting" : "Offline"}
          </span>
        </Show>
        <Show when={chromeless}>
          <IconButton label="Reload the page" onClick={() => location.reload()} class="size-7">
            <Refresh size={15} />
          </IconButton>
        </Show>
        <Show when={!sidebarHidden("shortcuts")}>
          <IconButton label={`Shortcuts (${keyText("Ctrl .")})`} onClick={() => setPrefix("")} class="size-7">
            <Keyboard size={15} />
          </IconButton>
        </Show>
        <IconButton
          label="Settings (,)"
          onClick={() => {
            p.onNavigate?.();
            setSettingsOpen(true);
          }}
          class="size-7 max-md:-mr-2"
        >
          <Cog size={15} />
        </IconButton>
        <IconButton label="Collapse the sidebar (|)" onClick={toggleNav} class="-mr-2 hidden size-7 md:inline-grid">
          <PanelLeft size={15} />
        </IconButton>
      </div>
      </Show>

      {/* The shortcut hint goes first when the sidebar is narrow, so the label keeps its room. */}
      <div class={cls("@container px-3 pb-2", p.rail && "pt-3")}>
        <button
          onClick={() => openPalette()}
          class="flex h-8 w-full min-w-0 items-center gap-2 rounded-lg border border-line bg-raised px-2.5 text-base text-fg-3 shadow-soft transition-colors hover:border-line-strong hover:text-fg-2"
        >
          <Search size={14} class="shrink-0" />
          <span class="min-w-0 truncate">Search or run…</span>
          <span class="ml-auto hidden shrink-0 @[14.5rem]:inline-flex">
            <Kbd>Mod k</Kbd>
          </span>
        </button>
      </div>

      <Show when={menu()} keyed>
        {(at) => <SidebarMenu at={at} onClose={() => setMenu(null)} />}
      </Show>
      <Show when={!p.rail}>
      <nav onContextMenu={openMenu} class={cls("flex gap-0.5 px-3 py-1", sidebarNav() === "icons" ? "flex-row" : "flex-col")}>
        <Show when={!sidebarHidden("agents")}>
        <NavItem
          to={{ view: "agents" }}
          icon={<Bot size={15} />}
          label="Agents"
          count={store.waiting().length || store.live().length}
          tone={store.waiting().length ? "waiting" : undefined}
          active={r().view === "agents" || r().view === "agent"}
          onNavigate={p.onNavigate}
        />
        </Show>
        <Show when={!sidebarHidden("skills")}>
          <NavItem to={{ view: "skills" }} icon={<Sparkles size={15} />} label="Skills" active={r().view === "skills"} onNavigate={p.onNavigate} />
        </Show>
        <Show when={!sidebarHidden("scheduled")}>
          <NavItem to={{ view: "scheduled" }} icon={<Clock size={15} />} label="Scheduled" count={runsNeedingYou()} tone="waiting" active={r().view === "scheduled"} onNavigate={p.onNavigate} />
        </Show>
        <Show when={!sidebarHidden("servers")}>
          <NavItem to={{ view: "servers" }} icon={<Globe size={15} />} label="Dev servers" count={state.servers.length} active={r().view === "servers"} onNavigate={p.onNavigate} />
        </Show>
        <Show when={!sidebarHidden("insights")}>
          <NavItem to={{ view: "insights" }} icon={<Chart size={15} />} label="Insights" active={r().view === "insights"} onNavigate={p.onNavigate} />
        </Show>
        <Show when={railItems().some((x) => !sidebarHidden(x.id as SidebarItem))}>
          <div class={cls("shrink-0 bg-line", sidebarNav() === "icons" ? "mx-1 w-px self-stretch" : "mx-2.5 my-1 h-px")} />
        </Show>
        <For each={railItems().filter((x) => !sidebarHidden(x.id as SidebarItem))}>
          {(x) => (
            <NavItem to={x.to()} icon={<Dynamic component={x.icon} size={15} />} label={x.label} count={x.count?.()} tone="waiting" active={x.owns(r())} onNavigate={p.onNavigate} />
          )}
        </For>
        <NavItem to={{ view: "plugins" }} icon={<Puzzle size={15} />} label="Plugins" count={troubled().length} tone="danger" active={r().view === "plugins"} onNavigate={p.onNavigate} />
      </nav>
      </Show>

      <div class={cls("min-h-0 flex-1 overflow-y-auto px-3 pb-3", p.rail ? "mt-2" : "mt-4")}>
        <GroupHeader
          title="Workspaces"
          count={workspaces().length}
          open={workspacesOpen()}
          onToggle={() => setWorkspacesOpen(!workspacesOpen())}
          agents={workspaceAgents()}
          addLabel="Open a workspace (O)"
          onAdd={() => openPalette("open")}
        />
        <Show when={workspacesOpen()}>
          <WorkspaceList onNavigate={p.onNavigate} />
        </Show>

        <GroupHeader
          title="Chats"
          class="mt-4"
          count={chats().length}
          open={chatsOpen()}
          onToggle={() => setChatsOpen(!chatsOpen())}
          agents={chatAgents()}
          addLabel={`New chat (${keyText("Shift c")})`}
          onAdd={newChat}
        />
        <Show when={chatsOpen()}>
          <ChatList onNavigate={p.onNavigate} />
        </Show>

        <Show when={openRuns().length}>
          <GroupHeader
            title="Scheduled"
            class="mt-4"
            count={openRuns().length}
            open={scheduledOpen()}
            onToggle={() => setScheduledOpen(!scheduledOpen())}
            agents={runAgents()}
          />
          <Show when={scheduledOpen()}>
            <ScheduledList onNavigate={p.onNavigate} />
          </Show>
        </Show>

        <Show when={otherAgents().length}>
          <GroupHeader
            title="Other agents"
            class="mt-4"
            count={otherAgents().length}
            open={othersOpen()}
            onToggle={() => setOthersOpen(!othersOpen())}
            agents={otherAgents()}
          />
          <Show when={othersOpen()}>
            <OtherAgents onNavigate={p.onNavigate} />
          </Show>
        </Show>

        <Show when={closedItems().length}>
          <button
            class="group mt-4 flex h-7 w-full items-center gap-2.5 rounded-lg px-2.5 text-sm text-fg-3 transition-colors hover:bg-hover/70 hover:text-fg-2"
            onClick={toggleClosed}
            aria-expanded={showClosed()}
          >
            <span class="grid size-[15px] shrink-0 place-items-center">
              <History size={14} />
            </span>
            <span class="tabular-nums">{closedItems().length} closed</span>
            <ChevronDown size={12} class={cls("ml-auto transition-transform", !showClosed() && "-rotate-90")} />
          </button>
          <Show when={showClosed()}>
            <ClosedList items={closedItems()} onNavigate={p.onNavigate} />
          </Show>
        </Show>
      </div>

      <Show when={(showFiveHour() && state.usage?.five_hour) || (showWeekly() && state.usage?.seven_day)}>
        <a href={href({ view: "insights" })} onClick={() => p.onNavigate?.()} class="flex flex-col gap-2 border-t border-line px-4 py-3 transition-colors hover:bg-hover/60" title="Open insights">
          <Show when={showFiveHour() && state.usage!.five_hour}>
            <Meter label="5-hour limit" w={state.usage!.five_hour!} />
          </Show>
          <Show when={showWeekly() && state.usage!.seven_day}>
            <Meter label="Weekly limit" w={state.usage!.seven_day!} />
          </Show>
        </a>
      </Show>
    </div>
  );
}

type SectionItem = { label: string; icon: typeof Bot; to: () => Route | null; count: () => number; tone: () => "waiting" | undefined };
const CORE_ITEMS: Record<string, SectionItem> = {
  // The one count of agents that wait for you, wherever they run.
  workspaces: { label: "Workspaces", icon: Workspaces, to: workspaceRoute, count: () => store.waiting().length, tone: () => "waiting" },
  agents: { label: "Agents", icon: Bot, to: () => ({ view: "agents" }), count: () => 0, tone: () => undefined },
  skills: { label: "Skills", icon: Sparkles, to: () => ({ view: "skills" }), count: () => 0, tone: () => undefined },
  scheduled: { label: "Scheduled", icon: Clock, to: () => ({ view: "scheduled" }), count: runsNeedingYou, tone: () => "waiting" },
  servers: { label: "Dev servers", icon: Globe, to: () => ({ view: "servers" }), count: () => state.servers.length, tone: () => undefined },
  insights: { label: "Insights", icon: Chart, to: () => ({ view: "insights" }), count: () => 0, tone: () => undefined },
};
const isCore = (s: Section) => s in CORE_ITEMS;
const sectionItem = (s: Section): SectionItem => {
  const x = railItems().find((r) => r.id === s);
  return x ? { label: x.label, icon: x.icon, to: x.to, count: x.count ?? (() => 0), tone: () => "waiting" } : CORE_ITEMS[s];
};

// A hidden item still shows while it is the current one, so the rail always marks where you are.
const shownSections = () => sectionOrder().filter((s) => !sidebarHidden(s as SidebarItem) || s === section());

function RailLink(p: {
  section: Section;
  to: () => Route | null;
  label: string;
  icon: JSX.Element;
  count?: number;
  tone?: "waiting";
  dragging: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
  onDragOver: (e: DragEvent & { currentTarget: HTMLElement }) => void;
}) {
  const on = () => section() === p.section;
  return (
    <a
      href={((to) => (to ? href(to) : "#"))(p.to())}
      title={`${p.label}. Drag to reorder. Right-click to hide items`}
      aria-label={p.label}
      aria-current={on() ? "page" : undefined}
      class={cls(railItem(on()), p.dragging && "opacity-50")}
      draggable="true"
      onDragStart={(e) => {
        e.dataTransfer!.effectAllowed = "move";
        e.dataTransfer!.setData("text/plain", p.section);
        p.onDragStart();
      }}
      onDragEnd={() => p.onDragEnd()}
      onDragOver={(e) => p.onDragOver(e)}
      onDrop={(e) => e.preventDefault()}
      onClick={(e) => {
        e.preventDefault();
        pickSection(p.section, () => {
          const to = p.to();
          if (to) go(to);
          else openPalette("open");
        });
      }}
    >
      <RailMark on={on()} side="left" />
      {p.icon}
      <RailBadge count={p.count} tone={p.tone} />
    </a>
  );
}

/** The quickest way to get going: a new agent, a new chat or a workspace. */
function NewButton() {
  const [at, setAt] = createSignal<{ x: number; y: number } | null>(null);
  let el!: HTMLButtonElement;
  const toggle = () => {
    if (at()) return setAt(null);
    const r = el.getBoundingClientRect();
    setAt({ x: r.right + 8, y: r.top });
  };
  const here = () => {
    const r = route();
    return r.view === "workspace" ? state.workspaces.find((w) => w.name === r.name) : undefined;
  };
  const item = (icon: JSX.Element, label: string, hint: string, keys: string, run: () => void, close: () => void) => (
    <button
      role="menuitem"
      class="flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left outline-none hover:bg-hover focus:bg-hover"
      onClick={() => (close(), run())}
    >
      <span class="grid size-8 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent">{icon}</span>
      <span class="min-w-0 flex-1">
        <span class="block text-base font-medium text-fg">{label}</span>
        <span class="block truncate text-xs text-fg-3">{hint}</span>
      </span>
      <Kbd class="shrink-0">{keys}</Kbd>
    </button>
  );
  return (
    <>
      <button
        ref={el}
        type="button"
        title="New agent, chat or workspace"
        aria-label="New"
        aria-expanded={!!at()}
        onClick={toggle}
        class={cls("relative grid size-9 shrink-0 place-items-center rounded-lg transition-colors", at() ? "bg-accent text-accent-fg" : "bg-accent-soft text-accent hover:bg-accent hover:text-accent-fg")}
      >
        <Plus size={18} stroke-width={2.25} />
      </button>
      <Show when={at()} keyed>
        {(pos) => {
          const close = () => setAt(null);
          return (
            <Popup at={pos} anchor={el} onClose={close} class="w-72">
              <div role="menu">
                {item(<Bot size={16} />, "New agent", here() ? `With a task in ${here()!.name}` : "With a task, in a folder you pick", "n", () => setComposer({ path: here()?.path ?? null }), close)}
                {item(<Chat size={16} />, "New chat", "Claude outside a repo", "Shift c", newChat, close)}
                {item(<Workspaces size={16} />, "Open a workspace", "A folder or repo to work in", "o", () => openPalette("open"), close)}
              </div>
            </Popup>
          );
        }}
      </Show>
    </>
  );
}

/** The column of icons left of the sidebar, as in VS Code. Each icon picks a part of the app; the sidebar shows that part's list. */
export function SidebarRail() {
  const [logo, startJuggle] = useJuggle();
  const [menu, setMenu] = createSignal<{ x: number; y: number } | null>(null);
  const [dragging, setDragging] = createSignal<Section | null>(null);
  const button = (label: string, icon: JSX.Element, run: () => void) => (
    <button type="button" title={label} aria-label={label} onClick={run} class={railItem(false)}>
      {icon}
    </button>
  );
  const link = (sec: Section) => {
    const it = sectionItem(sec);
    return (
      <RailLink
        section={sec}
        to={it.to}
        label={it.label}
        icon={<Dynamic component={it.icon} size={18} />}
        count={it.count()}
        tone={it.tone()}
        dragging={dragging() === sec}
        onDragStart={() => setDragging(sec)}
        onDragEnd={() => setDragging(null)}
        onDragOver={(e) => {
          const from = dragging();
          // Core icons and plugin icons each keep to their own group.
          if (!from || isCore(from) !== isCore(sec)) return;
          e.preventDefault();
          if (from === sec) return;
          const all = sectionOrder();
          const after = all.indexOf(sec) > all.indexOf(from);
          // Move only past the middle of the icon, so it does not flip back and forth.
          const r = e.currentTarget.getBoundingClientRect();
          if (after ? e.clientY > r.top + r.height / 2 : e.clientY < r.top + r.height / 2) moveSection(from, after ? (all[all.indexOf(sec) + 1] ?? null) : sec);
        }}
      />
    );
  };
  const pluginsOn = () => route().view === "plugins";
  return (
    <div class="flex h-full w-full flex-col items-center gap-1 py-3" onContextMenu={(e) => (e.preventDefault(), setMenu({ x: e.clientX, y: e.clientY }))}>
      <Show when={menu()} keyed>
        {(at) => <SidebarMenu at={at} onClose={() => setMenu(null)} rail />}
      </Show>
      <button type="button" onClick={startJuggle} aria-label="Juggle" class="mb-1 grid size-9 shrink-0 place-items-center rounded-lg">
        <img src={logo()} alt="" class="size-8" />
      </button>
      {button(`Search or run (${keyText("Mod k")})`, <Search size={18} />, () => openPalette())}
      <Show when={!sidebarHidden("new")}>
        <NewButton />
      </Show>
      <div class="my-1 h-px w-6 shrink-0 bg-line" />
      <For each={shownSections().filter(isCore)}>{link}</For>
      <Show when={shownSections().some((x) => !isCore(x))}>
        <div class="my-1 h-px w-6 shrink-0 bg-line" title="Plugins" />
      </Show>
      <For each={shownSections().filter((x) => !isCore(x))}>{link}</For>

      <div class="flex-1" />
      {button("Reload the page", <Refresh size={18} />, () => location.reload())}
      <Show when={!sidebarHidden("shortcuts")}>{button(`Shortcuts (${keyText("Ctrl .")})`, <Keyboard size={18} />, () => setPrefix(""))}</Show>
      <a href={href({ view: "plugins" })} title="Plugins" aria-label="Plugins" aria-current={pluginsOn() ? "page" : undefined} class={railItem(pluginsOn())}>
        <RailMark on={pluginsOn()} side="left" />
        <Puzzle size={18} />
        <RailBadge count={troubled().length} tone="danger" />
      </a>
      {button("Settings (,)", <Cog size={18} />, () => setSettingsOpen(true))}
      {/* Only a lost connection shows, as the page then stops updating. */}
      <Show when={connection() !== "live"}>
        <span class="relative mt-1 flex size-2" title={connection() === "connecting" ? "Connecting" : "Offline: reconnecting"}>
          <span class={cls("absolute inset-0 animate-ping rounded-full opacity-60", connection() === "connecting" ? "bg-waiting" : "bg-danger")} />
          <span class={cls("relative size-2 rounded-full", connection() === "connecting" ? "bg-waiting" : "bg-danger")} />
        </span>
      </Show>
    </div>
  );
}

/** The sidebar over the page, when the window has no room for it beside the page. */
export function SidebarFloat() {
  let el!: HTMLElement;
  const outside = (e: MouseEvent) => {
    const t = e.target as Element;
    if (!el.contains(t) && !t.closest?.("[data-nav-edge]")) setPeek(false);
  };
  const key = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    setPeek(false);
  };
  document.addEventListener("mousedown", outside);
  window.addEventListener("keydown", key, true);
  onCleanup(() => {
    document.removeEventListener("mousedown", outside);
    window.removeEventListener("keydown", key, true);
  });
  return (
    <aside ref={el} class="fixed inset-y-0 z-40 border-r border-line bg-panel shadow-float animate-fade-in" style={{ left: `${RAIL_WIDTH}px`, width: `${navWidth.width()}px` }}>
      <SidebarContent onNavigate={() => setPeek(false)} />
      <Resizer size={navWidth} side="right" label="Sidebar width" fold={navFloat} />
    </aside>
  );
}

/** What the sidebar beside the rail holds: the workspaces, or the list of the page shown, which the page puts in itself. */
export function SidebarContent(p: { onNavigate?: () => void }) {
  const slot = (el: HTMLElement) => {
    setSidebarSlot(el);
    onCleanup(() => setSidebarSlot((s) => (s === el ? null : s)));
  };
  return (
    <Show when={section() === "workspaces"} fallback={<div ref={slot} class="flex h-full min-h-0 flex-col" />}>
      <Sidebar rail onNavigate={p.onNavigate} />
    </Show>
  );
}
