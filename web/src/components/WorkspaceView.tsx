import { For, Match, Show, Switch, createEffect, createMemo, createSignal, lazy, onCleanup, onMount, untrack } from "solid-js";
import { Dynamic } from "solid-js/web";
import { getJSON, type Agent, type Branches, type Commit, type GitFile, type Win, type Workspace } from "../api";
import { act, agentLabel, ask, backTo, closeAllWindows, closeWindow as closeWin, closeWindows, closeWorkspace as closeWs, draft, forgetLastWindow, go, hasAgent, isBusy, modalOpen, lastWindow, moveWindow, noAgent, openDiff, pinDiff, type DiffTarget, diffId, diffTabs, goWhenShown, isDiff, setModes, startBranch, state, store, tilde, toast, viewOf } from "../store";
import { active, fromPlugin, panelItems, pipelineSources, pipelineStatus, pluginOf, tabView } from "../plugins";
import type { PanelItem } from "../plugins/types";
import { atLeastLg, cls, layoutChar, modelName, tokens } from "../util";
import { DiffPane } from "./ChangesReview";
import { OpenWorkspace } from "./OpenWorkspace";
import { FilePane, FileTree, setFindFile, type Mark } from "./FileView";
import { Commits, MenuItem as PopupItem, Popup, amendFor, setAmendFor } from "./Commits";
import { Stashes, askStash } from "./Stashes";
import { Conversation, TrustButtons } from "./Conversation";
import { MemoryPanel } from "./Memory";
import { ServersPanel } from "./Servers";
import { SkillsPanel } from "./Skills";
import { questionsOf } from "../questions";
import { AgentHistory, SessionPane, showAgentHistory } from "./AgentHistory";
import { Archive, ArrowDown, ArrowUp, Bot, Check, ChevronDown, Hand, Done, History, More, Branch, Chat, File, Globe, Layers, Maximize, Minimize, Minus, Pipeline, Plus, Refresh, Rename, Sparkles, Terminal as TermIcon, Trash, Undo, X } from "./icons";
import { Badge, Button, Edge, Empty, Guard, IconButton, MenuButton, RailBadge, RailMark, Spinner, railItem, StatusPill, WindowIcon, kindIcon, SectionTitle, Resizer, type MenuItem } from "./ui";
import { agentsView, setAgentsView, focus, groupOf, movePanelTab, panelTab, panelTabs, panelWidth, setPanelTab, showTree, splitWith, type PanelTab, showPanel, toggleFocus, togglePanel } from "../layout";
import { type Edge as Side, type Node } from "../splits";
import { panelTabHidden, setLastAgentView, tabsMode, togglePanelTabHidden, type PANEL_TAB_IDS } from "../settings";

type TabId = (typeof PANEL_TAB_IDS)[number];
import { TabHost, nextPane, type HostWindows } from "./TabHost";

const Terminal = lazy(() => import("./Terminal").then((m) => ({ default: m.Terminal })));

const FILE_TONE: Record<string, string> = { M: "text-waiting", A: "text-add", D: "text-del", R: "text-working", "?": "text-add", U: "text-danger" };

// The terminal shows the dialog too, but answering there needs the keyboard in the right pane.
function PermissionBar(p: { agent: Agent }) {
  const a = () => p.agent;
  return (
    <div class="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-waiting/40 bg-waiting-soft/50 px-4 py-2 animate-fade-in">
      <Hand size={14} class="shrink-0 text-waiting" />
      <span class="min-w-0 flex-1 truncate text-sm font-medium text-waiting">{a().message ?? "Claude asks for permission"}</span>
      <div class="flex gap-2">
        <Show when={!questionsOf(a().pending_tool)} fallback={<span class="text-sm text-fg-3">Answer it in the terminal or the chat</span>}>
          <Button
            variant="approve"
            size="sm"
            disabled={!a().reachable}
            title={a().reachable ? undefined : "Answer it in its own terminal"}
            loading={isBusy(`approve:${a().key}`)}
            onClick={() => act({ type: "approve", agent: a().key, pending_tool: a().pending_tool }, { key: `approve:${a().key}` })}
          >
            <Check size={14} stroke-width={2.25} /> Approve
          </Button>
          <Button size="sm" disabled={!a().reachable} loading={isBusy(`deny:${a().key}`)} onClick={() => act({ type: "deny", agent: a().key, pending_tool: a().pending_tool }, { key: `deny:${a().key}` })}>
            <X size={14} /> Deny
          </Button>
        </Show>
      </div>
    </div>
  );
}

const modeOf = (w: Win) => (w.kind === "agent" ? viewOf(w.id) : "terminal");

/** One window's content: its terminal, or the chat for an agent. */
function WindowPane(p: { win: Win; focus: boolean }) {
  const agent = () => (p.win.agent ? store.agentsByKey().get(p.win.agent) : undefined);
  const mode = () => modeOf(p.win);
  const showTerminal = () => {
    setModes((s) => ({ ...s, [p.win.id]: "terminal" }));
    setLastAgentView("terminal");
  };
  return (
    <div class="flex h-full min-h-0 flex-col">
      <Show when={mode() !== "chat" && agent()?.needs_permission && agent()}>{(a) => <PermissionBar agent={a()} />}</Show>
      <Show when={mode() !== "chat" && agent()?.needs_trust && agent()}>
        {(a) => (
          <div class="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-waiting/40 bg-waiting-soft/50 px-4 py-2 animate-fade-in">
            <Hand size={14} class="shrink-0 text-waiting" />
            <span class="min-w-0 flex-1 truncate text-sm font-medium text-waiting">{a().message}</span>
            <TrustButtons agent={a()} />
          </div>
        )}
      </Show>
      <div class="min-h-0 flex-1">
        <Show
          when={mode() === "chat" && agent()}
          fallback={
            // A Claude shows in state once its SessionStart hook reports; until then its chat has nothing to show.
            <Show when={mode() === "chat" && state.agent.claude} fallback={<Terminal window={p.win.id} index={p.win.index} focus={p.focus} />}>
              <div class="grid h-full place-items-center">
                <div class="flex flex-col items-center gap-3 text-sm text-fg-3">
                  <Spinner size={18} />
                  <span>Starting {agentLabel()}…</span>
                  <Button size="sm" variant="secondary" onClick={showTerminal}>
                    Show the terminal
                  </Button>
                </div>
              </div>
            </Show>
          }
        >
          {(a) => <Conversation agent={a()} />}
        </Show>
      </div>
    </div>
  );
}

/** The letter of one column of git's XY code: index for staged, worktree for unstaged. */
function fileCode(code: string, side: "staged" | "unstaged") {
  const c = code === "??" ? "?" : code[side === "staged" ? 0 : 1];
  return { letter: c === "?" ? "U" : c, tone: FILE_TONE[c] ?? "text-fg-2", title: code === "??" ? "Untracked" : code };
}

const isStaged = (code: string) => code[0] !== "." && code[0] !== "?";
const isUnstaged = (code: string) => code === "??" || code[1] !== ".";
const baseName = (file: string) => file.replace(/\/$/, "").split("/").pop()!;

/** Stage, unstage or discard files, asking first before a discard. */
function changeFiles(ws: Workspace, type: "stage" | "unstage" | "discard", files: GitFile[]) {
  const names = files.map((f) => f.path);
  const run = () => void act({ type, workspace: ws.name, files: names }, { key: `git:${ws.name}` });
  if (type !== "discard") return run();
  const untracked = files.filter((f) => f.code === "??").length;
  const one = files.length === 1;
  ask({
    title: one ? (untracked ? `Delete ${baseName(names[0])}?` : `Discard the changes in ${baseName(names[0])}?`) : `Discard ${files.length} changes?`,
    body: untracked
      ? `${one ? "The file is untracked: it is" : `${untracked} untracked ${untracked === 1 ? "file is" : "files are"}`} deleted for good. This cannot be undone.`
      : "Staged changes stay. This cannot be undone.",
    confirm: untracked && one ? "Delete" : "Discard",
    danger: true,
    run,
  });
}

function ChangeGroup(p: { ws: Workspace; side: "staged" | "unstaged"; files: GitFile[] }) {
  const [open, setOpen] = createSignal(true);
  const staged = () => p.side === "staged";
  const busy = () => isBusy(`git:${p.ws.name}`);
  const tool = "grid size-5 shrink-0 place-items-center rounded text-fg-3 hover:bg-hover hover:text-fg disabled:opacity-40";
  // Shown on hover with a mouse; a touch screen has no hover, so there they always show.
  const onHover = "md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100";
  const actions = (files: GitFile[]) => (
    <>
      <button class={tool} disabled={busy()} title="Stash" aria-label="Stash" onClick={(e) => (e.stopPropagation(), askStash(p.ws, files.map((f) => f.path)))}>
        <Archive size={12} />
      </button>
      <Show when={!staged()}>
        <button class={tool} disabled={busy()} title="Discard changes" aria-label="Discard changes" onClick={(e) => (e.stopPropagation(), changeFiles(p.ws, "discard", files))}>
          <Undo size={12} />
        </button>
      </Show>
      <button
        class={tool}
        disabled={busy()}
        title={staged() ? "Unstage" : "Stage"}
        aria-label={staged() ? "Unstage" : "Stage"}
        onClick={(e) => (e.stopPropagation(), changeFiles(p.ws, staged() ? "unstage" : "stage", files))}
      >
        {staged() ? <Minus size={12} /> : <Plus size={12} />}
      </button>
    </>
  );
  return (
    <div class="flex flex-col">
      <div class="group flex items-center gap-1 px-1 py-0.5">
        <SectionTitle class="flex-1" count={p.files.length} open={open()} onToggle={() => setOpen(!open())}>
          {staged() ? "Staged" : "Unstaged"}
        </SectionTitle>
        <div class={cls("flex items-center gap-0.5", onHover)}>{actions(p.files)}</div>
      </div>
      <Show when={open()}>
        <For each={p.files}>
          {(f) => {
            const file = () => f.path;
            const c = () => fileCode(f.code, p.side);
            // Git lists an untracked directory once, with a trailing slash.
            const i = () => (file().endsWith("/") ? -1 : file().lastIndexOf("/"));
            return (
              <div
                role="button"
                tabIndex={0}
                class="group flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-left hover:bg-hover"
                title={`${c().title}: ${file()}`}
                onClick={() => openDiff({ workspace: p.ws.name, path: p.ws.path, file: file(), title: file(), stage: p.side })}
                onKeyDown={(e) => e.key === "Enter" && e.currentTarget.click()}
              >
                <span class={cls("w-3 shrink-0 text-center font-mono text-xs font-semibold", c().tone)}>{c().letter}</span>
                <span class="min-w-0 flex-1 truncate font-mono text-sm">
                  <span class="text-fg">{file().slice(i() + 1)}</span>
                  <Show when={i() > 0}>
                    <span class="ml-1.5 text-fg-3">{file().slice(0, i())}</span>
                  </Show>
                </span>
                <div class={cls("flex shrink-0 items-center gap-0.5", onHover)}>{actions([f])}</div>
              </div>
            );
          }}
        </For>
      </Show>
    </div>
  );
}

/** The core tabs of the side panel. Plugins add theirs, see plugins/index.ts. */
const CORE_PANELS: PanelItem[] = [
  {
    id: "agents",
    label: "Agents",
    icon: Bot,
    badge: (p) => <RailBadge count={(store.byWorkspace().get(p.ws.name) ?? []).filter((a) => a.status === "waiting").length} tone="waiting" />,
    view: AgentsPanel,
  },
  { id: "files", label: "Files", icon: File, view: FilesPanel },
  { id: "git", label: "Git", icon: Branch, badge: (p) => <RailBadge count={p.ws.git?.files.length} />, view: GitPanel },
  { id: "skills", label: "Skills", icon: Sparkles, view: SkillsPanel },
  { id: "servers", label: "Dev servers", icon: Globe, badge: (p) => <RailBadge count={p.ws.servers.length} />, view: ServersPanel },
  {
    id: "ci",
    label: "Pipelines",
    icon: Pipeline,
    available: (ws) => pipelineSources(ws).length > 0,
    missing: "no plugin has pipelines here",
    badge: (p) => <PipelineDot status={pipelineStatus(p.ws)} />,
    view: PipelinesPanel,
  },
];
const isCorePanel = (id: PanelTab) => CORE_PANELS.some((x) => x.id === id);
const panelOf = (id: PanelTab) => [...CORE_PANELS, ...panelItems()].find((x) => x.id === id) ?? CORE_PANELS[2];
/** With one source of pipelines, the Pipelines tab takes that plugin's icon and name, as the Plugins view shows them. */
function panelLook(id: PanelTab, ws: Workspace) {
  const it = panelOf(id);
  const src = id === "ci" ? pipelineSources(ws) : [];
  const plugin = src.length === 1 ? pluginOf(src[0].id) : undefined;
  return plugin ? { label: plugin.name, icon: plugin.icon } : { label: it.label, icon: it.icon };
}
const [draggingTab, setDraggingTab] = createSignal<PanelTab | null>(null);

/** The tabs a workspace's side panel shows, and the one on screen. */
function panelTabsOf(ws: () => Workspace) {
  // A hidden tab still shows while it is the current one, so a jump to it from elsewhere lands somewhere visible.
  const available = (t: PanelTab) => panelOf(t).available?.(ws()) ?? true;
  const tabs = createMemo(() => {
    const shown = panelTabs().filter((t) => available(t) && (!panelTabHidden(t as TabId) || t === panelTab()));
    return shown.length ? shown : (["git"] as PanelTab[]);
  });
  const current = () => (tabs().includes(panelTab()) ? panelTab() : tabs()[0]);
  return { available, tabs, current };
}

/**
 * The column of tab icons at the right edge, as in VS Code. It stays when the panel is collapsed,
 * so the counts on the icons still show. A click on the open tab collapses the panel.
 */
function PanelRail(p: { ws: Workspace }) {
  const { available, tabs, current } = panelTabsOf(() => p.ws);
  const pick = (t: PanelTab) => {
    if (!showPanel()) {
      setPanelTab(t);
      togglePanel();
    } else if (current() === t) togglePanel();
    else setPanelTab(t);
  };
  const hideTab = (t: PanelTab) => {
    const hiding = !panelTabHidden(t as TabId);
    togglePanelTabHidden(t as TabId);
    if (hiding && current() === t) {
      const next = panelTabs().find((x) => x !== t && available(x) && !panelTabHidden(x as TabId));
      if (next) setPanelTab(next);
    }
  };
  const [menu, setMenu] = createSignal<{ x: number; y: number } | null>(null);
  return (
    <div
      class="flex h-full w-12 shrink-0 flex-col items-center gap-1 border-l border-line bg-panel py-3"
      role="tablist"
      aria-orientation="vertical"
      onContextMenu={(e) => (e.preventDefault(), setMenu({ x: e.clientX, y: e.clientY }))}
    >
      <For each={tabs()}>
        {(tab) => {
          const on = () => showPanel() && current() === tab;
          // A line sets the plugins' tabs apart from the core ones.
          const first = () => !isCorePanel(tab) && tabs().find((t) => !isCorePanel(t)) === tab;
          return (
            <>
            <Show when={first()}>
              <div class="my-1 h-px w-6 shrink-0 bg-line" />
            </Show>
            <button
              role="tab"
              aria-selected={on()}
              aria-label={panelLook(tab, p.ws).label}
              title={`${fromPlugin(tab, panelLook(tab, p.ws).label)}. Drag to reorder. Right-click to hide tabs`}
              draggable="true"
              class={cls(railItem(on()), draggingTab() === tab && "opacity-50")}
              onClick={() => pick(tab)}
              onDragStart={(e) => {
                e.dataTransfer!.effectAllowed = "move";
                e.dataTransfer!.setData("text/plain", tab);
                setDraggingTab(tab);
              }}
              onDragEnd={() => setDraggingTab(null)}
              onDragOver={(e) => {
                const from = draggingTab();
                if (!from || isCorePanel(from) !== isCorePanel(tab)) return;
                e.preventDefault();
                if (from === tab) return;
                const all = panelTabs();
                const after = all.indexOf(tab) > all.indexOf(from);
                // Move only past the middle of the icon, so it does not flip back and forth.
                const r = e.currentTarget.getBoundingClientRect();
                if (after ? e.clientY > r.top + r.height / 2 : e.clientY < r.top + r.height / 2) movePanelTab(from, after ? (all[all.indexOf(tab) + 1] ?? null) : tab);
              }}
              onDrop={(e) => e.preventDefault()}
            >
              <RailMark on={on()} side="right" />
              <Dynamic component={panelLook(tab, p.ws).icon} size={18} />
              <Show when={panelOf(tab).badge} keyed>
                {(badge) => <Dynamic component={badge} ws={p.ws} />}
              </Show>
            </button>
            </>
          );
        }}
      </For>
      <Show when={menu()} keyed>
        {(at) => {
          const close = () => setMenu(null);
          const check = (on: boolean) => <Check size={13} class={on ? "" : "invisible"} />;
          return (
            <Popup at={at} onClose={close} class="min-w-[12rem]">
              <div role="menu">
                <div class="px-2.5 pb-1 pt-1.5 text-xs font-medium text-fg-3">Tabs</div>
                <For each={panelTabs()}>
                  {(t) => (
                    <PopupItem
                      icon={check(!panelTabHidden(t as TabId))}
                      label={panelOf(t).label + (available(t) ? "" : ` (${panelOf(t).missing})`)}
                      run={() => hideTab(t)}
                      close={close}
                    />
                  )}
                </For>
              </div>
            </Popup>
          );
        }}
      </Show>
    </div>
  );
}

function GitPanel(p: { ws: Workspace }) {
  const g = () => p.ws.git;
  // A new branch tracks the one it was made from, like origin/main, until its first push.
  const pushed = () => !!g()?.branch && !!g()!.upstream?.endsWith(`/${g()!.branch}`);
  const canPush = () => !!g()?.branch && g()!.remotes.length > 0 && (!pushed() || g()!.ahead > 0);
  // The upstream is only fetched by the pull itself, so behind is often 0 here.
  const canPull = () => !!g()?.branch && !!g()!.upstream;
  const push = () => {
    const { branch, push_remote: remote, remotes } = g()!;
    const choices = remote ? undefined : [...remotes].sort((a, b) => Number(b === "origin") - Number(a === "origin"));
    ask({
      title: `Push ${branch}?`,
      body: remote ? `It goes to ${remote}/${branch}.` : `The branch has no upstream. Choose the remote; it goes to a branch named ${branch} there.`,
      choices,
      confirm: "Push",
      run: (choice) => act({ type: "push", workspace: p.ws.name, remote: choice }, { key: `push:${p.ws.name}` }),
    });
  };
  const plural = (n: number) => (n === 1 ? "" : "s");
  // Mirrors git::branch_dir: next to the checkout, named after it and the branch.
  const dir = (name: string) => `${p.ws.short_path.replace(/\/+$/, "")}-${(name || "<name>").replaceAll("/", "-")}`;
  const workspaceAt = (path: string | null) => (path ? state.workspaces.find((w) => w.path === path) : undefined);
  /** The branches other than the current one. Local ones first; a remote one only when no local branch has its name, as git then makes one that tracks it. */
  const otherBranches = () => {
    const current = g()?.branch;
    const [list, setList] = createSignal<Branches["branches"]>([]);
    const [failed, setFailed] = createSignal(false);
    getJSON<Branches>(`/api/branches?path=${encodeURIComponent(p.ws.path)}`).then(
      (b) => setList(b.branches),
      (e) => {
        setFailed(true);
        toast(`Could not list branches: ${(e as Error).message}`, true);
      },
    );
    /** Without the list, a name that is not found may still be a branch. */
    const unsure = (name: string) => (failed() ? `Could not list the branches, so this takes ${name} as new. ` : "");
    const existing = () => {
      const names = new Set(list().flatMap(([kind, name]) => (kind === "local" ? [name] : [])));
      const out: { name: string; worktree: string | null; remote: string | null }[] = [];
      for (const [kind, name, , worktree] of list()) {
        if (kind === "local") {
          if (name !== current) out.push({ name, worktree, remote: null });
          continue;
        }
        const [remote, short] = [name.slice(0, name.indexOf("/")), name.slice(name.indexOf("/") + 1)];
        if (!names.has(short)) {
          names.add(short);
          out.push({ name: short, worktree: null, remote });
        }
      }
      return out;
    };
    const find = (name: string) => existing().find((b) => b.name === name);
    const detail = (b: ReturnType<typeof find> & {}) => (workspaceAt(b.worktree) ? "open" : b.worktree ? "worktree" : (b.remote ?? "branch"));
    const suggest = (q: string) =>
      existing()
        .filter((b) => b.name.toLowerCase().includes(q.toLowerCase()))
        .slice(0, 50)
        .map((b) => ({ value: b.name, label: b.name, detail: detail(b) }));
    return { find, suggest, unsure };
  };
  const openBranch = (branch: string) =>
    act({ type: "open_branch", workspace: p.ws.name, branch }, { key: `start_branch:${p.ws.name}` }).then(
      (r) => r.ok && (r.workspace ? go({ view: "workspace", name: r.workspace, window: null }) : r.path && go({ view: "open", path: r.path })),
    );
  const newBranch = () => {
    const from = g()!.branch!;
    const { find, suggest, unsure } = otherBranches();
    const note = (name: string) => {
      const b = find(name);
      if (!name) return `Pick a branch, or type a name for a new one from ${from}.`;
      if (!b) return `${unsure(name)}New branch from ${from} in ${dir(name)}. The agent starts there; Merge back puts it into ${from}.`;
      const ws = workspaceAt(b.worktree);
      if (ws) return `Goes to the workspace ${ws.name}.`;
      if (b.worktree) return `Opens a workspace in ${tilde(b.worktree)}.`;
      return `Checks out ${b.remote ? `${b.remote}/${name}` : name} in ${dir(name)}.`;
    };
    ask({
      title: "Worktree branch",
      input: { placeholder: "Branch name", note, suggest },
      confirm: (name) => (find(name) ? "Open" : "Start"),
      run: (branch) => {
        if (!branch) return;
        if (find(branch)) return void openBranch(branch);
        void startBranch(p.ws.name, branch).then((r) => r.ok && r.workspace && go({ view: "workspace", name: r.workspace, window: r.window ?? null }));
      },
    });
  };
  const switchBranch = () => {
    const from = g()!.branch ?? g()!.commit ?? "HEAD";
    const { find, suggest, unsure } = otherBranches();
    const changes = g()!.files.filter((f) => f.code !== "??").length;
    const busyAgent = state.agents.some((a) => a.workspace === p.ws.name && (a.status === "working" || a.status === "waiting"));
    const note = (name: string) => {
      const b = find(name);
      if (b?.worktree) {
        const ws = workspaceAt(b.worktree);
        return ws ? `Checked out in the workspace ${ws.name}. Goes there.` : `Checked out in ${tilde(b.worktree)}. Opens a workspace there.`;
      }
      if (busyAgent) return "An agent is busy here. Switch when it is done.";
      if (changes) return `${changes} uncommitted change${plural(changes)}. Commit or stash them first.`;
      if (!name) return `Pick a branch, or type a name for a new one from ${from}.`;
      if (!b) return `${unsure(name)}New branch from ${from}, checked out here.`;
      return b.remote ? `Checks out ${name} here, tracking ${b.remote}/${name}.` : `Checks out ${name} here.`;
    };
    ask({
      title: "Switch branch",
      input: { placeholder: "Branch name", note, suggest },
      confirm: (name) => (find(name)?.worktree ? "Open" : find(name) || !name ? "Switch" : "Create"),
      run: (branch) => {
        if (!branch) return;
        if (find(branch)?.worktree) return void openBranch(branch);
        void act({ type: "switch_branch", workspace: p.ws.name, branch }, { key: `switch_branch:${p.ws.name}` });
      },
    });
  };
  const mergeBack = () => {
    const { branch, base, base_ahead: n, base_behind: m } = g()!;
    ask({
      title: `Merge ${n} commit${plural(n)} from ${branch} into ${base}?`,
      body: m ? `${base} has ${m} new commit${plural(m)}, so ${branch} is rebased on it first. On a conflict nothing changes.` : `${base} moves forward to ${branch}. No merge commit.`,
      confirm: "Merge",
      run: () =>
        act({ type: "merge_back", workspace: p.ws.name }, { key: `merge_back:${p.ws.name}` }).then(
          (r) => r.ok && toast(`${r.message ?? "Merged"}. Close the workspace to remove the worktree.`),
        ),
    });
  };
  const branchItems = (): MenuItem[] => [
    { label: "Switch branch…", icon: <Branch size={13} />, run: switchBranch },
    ...(g()?.branch ? [{ label: "Worktree branch…", icon: <Plus size={13} />, run: newBranch }] : []),
  ];
  const [message, setMessage] = createSignal("");
  const [amend, setAmend] = createSignal(false);
  const [last, setLast] = createSignal<Commit | null>(null);
  const fullMessage = (c: Commit) => (c.message ? `${c.title}\n\n${c.message}` : c.title);
  let messageBox: HTMLTextAreaElement | undefined;
  const fit = () => messageBox && ((messageBox.style.height = "auto"), (messageBox.style.height = `${messageBox.scrollHeight + 2}px`));
  createEffect(() => (message(), queueMicrotask(fit)));
  const toggleAmend = async (on: boolean) => {
    setAmend(on);
    if (!on) {
      if (last() && message() === fullMessage(last()!)) setMessage("");
      return;
    }
    const r = await getJSON<{ commits: Commit[] }>(`/api/commits?${new URLSearchParams({ path: p.ws.path, limit: "1" })}`).catch(() => null);
    const c = r?.commits[0] ?? null;
    setLast(c);
    if (c && amend() && !message().trim()) setMessage(fullMessage(c));
  };
  createEffect(() => {
    if (amendFor() !== p.ws.name) return;
    setAmendFor(null);
    void toggleAmend(true).then(() => messageBox?.focus());
  });
  createEffect(() => (p.ws.name, untrack(() => (setAmend(false), setMessage("")))));
  const commit = () => {
    const amending = amend();
    const run = () =>
      void act({ type: "commit", workspace: p.ws.name, message: message(), amend: amending }, { key: `commit:${p.ws.name}` }).then((r) => {
        if (!r.ok) return;
        setMessage("");
        setAmend(false);
      });
    if (!amending || last()?.unpushed !== false || !g()?.upstream) return run();
    ask({
      title: `Amend ${last()!.short}?`,
      body: `It is already on ${g()!.upstream}. Amending rewrites it, so the next push must force.`,
      confirm: "Amend",
      danger: true,
      run,
    });
  };
  // Without a fetch, ahead and behind compare with what the remote had at the last one.
  const fetchable = createMemo(() => (g()?.remotes.length ? p.ws.name : null));
  createEffect(() => {
    const name = fetchable();
    if (name) void act({ type: "fetch", workspace: name, auto: true }, { key: `fetch:${name}`, quiet: true });
  });
  const stagedFiles = () => g()?.files.filter((f) => isStaged(f.code)) ?? [];
  const unstagedFiles = () => g()?.files.filter((f) => isUnstaged(f.code)) ?? [];
  const staged = () => stagedFiles().length > 0;
  const commitLabel = () => (amend() ? "Amend" : staged() ? "Commit staged" : "Commit all");
  const commitTitle = () =>
    amend()
      ? staged()
        ? "Put the staged changes in the last commit"
        : g()?.files.length
          ? "Put all changes in the last commit"
          : "Change the last commit's message"
      : staged()
        ? "Commit the staged changes"
        : "Commit all changes";
  return (
    <>
          <Show when={g()}>
            <section class="border-b border-line px-3 py-2">
              <div class="flex items-center gap-1">
                <button
                  class="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 py-1 font-mono text-sm text-fg hover:bg-hover disabled:opacity-60"
                  disabled={isBusy(`switch_branch:${p.ws.name}`)}
                  onClick={switchBranch}
                  title="Switch to another branch in this checkout"
                >
                  <Show when={isBusy(`switch_branch:${p.ws.name}`)} fallback={<Branch size={12} class="shrink-0" />}>
                    <Spinner size={12} />
                  </Show>
                  <span class="truncate">{g()!.branch ?? `HEAD @ ${g()!.commit ?? "?"}`}</span>
                  <Show when={g()!.base}>
                    <span class="shrink-0 text-fg-3">← {g()!.base}</span>
                  </Show>
                  <ChevronDown size={12} class="ml-auto shrink-0 text-fg-3" />
                </button>
                <Show when={isBusy(`start_branch:${p.ws.name}`)}>
                  <Spinner size={12} />
                </Show>
                <MenuButton label="Branch actions" icon={<More size={14} />} size="sm" align="right" items={branchItems()} />
              </div>
              <Show when={g()!.base}>
                <div class="px-1.5 text-xs text-fg-3">
                  {g()!.base_ahead
                    ? `${g()!.base_ahead} commit${plural(g()!.base_ahead)} to merge into ${g()!.base}` + (g()!.base_behind ? `, which has ${g()!.base_behind} new` : "")
                    : `Started from ${g()!.base}. Nothing to merge yet.`}
                </div>
              </Show>
            </section>
          </Show>

          <section class="flex shrink-0 flex-col p-3">
            <div class="mb-2 flex items-center gap-2 px-1">
              <SectionTitle>Changes</SectionTitle>
              <Show when={g()}>
                <span class="font-mono text-xs tabular-nums">
                  <span class="text-add">+{g()!.added}</span> <span class="text-del">−{g()!.removed}</span>
                </span>
              </Show>
              <Show when={g()?.files.length}>
                <button class="ml-auto text-sm text-fg-2 hover:text-fg" title="Set the changes aside in the stash" onClick={() => askStash(p.ws)}>
                  Stash
                </button>
                <button class="text-sm text-fg-2 hover:text-fg" onClick={() => openDiff({ workspace: p.ws.name, path: p.ws.path, file: null, title: `All changes in ${p.ws.name}` })}>
                  View diff
                </button>
              </Show>
              <Show when={g()}>
                <button
                  class={cls("grid size-6 place-items-center rounded-md text-fg-3 hover:bg-hover hover:text-fg", !g()!.files.length && "ml-auto")}
                  aria-label="Refresh changes"
                  title="Refresh changes"
                  disabled={isBusy(`refresh_git:${p.ws.name}`)}
                  onClick={() => void act({ type: "refresh_git", workspace: p.ws.name }, { key: `refresh_git:${p.ws.name}`, quiet: true })}
                >
                  <Show when={isBusy(`refresh_git:${p.ws.name}`)} fallback={<Refresh size={13} />}>
                    <Spinner size={12} />
                  </Show>
                </button>
              </Show>
            </div>
            <Show when={g()} fallback={<div class="px-1 text-sm text-fg-3">Not a git repository</div>}>
              <Show when={g()!.files.length} fallback={<div class="px-1 text-sm text-fg-3">Working tree clean</div>}>
                <div class="flex flex-col gap-1">
                  <Show when={stagedFiles().length}>
                    <ChangeGroup ws={p.ws} side="staged" files={stagedFiles()} />
                  </Show>
                  <Show when={unstagedFiles().length}>
                    <ChangeGroup ws={p.ws} side="unstaged" files={unstagedFiles()} />
                  </Show>
                </div>
              </Show>
            </Show>
            <Show when={g()?.files.length || amend()}>
              <form
                class="mt-2 flex items-start gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (message().trim() || amend()) commit();
                }}
              >
                <textarea
                  ref={messageBox}
                  rows={1}
                  value={message()}
                  onInput={(e) => setMessage(e.currentTarget.value)}
                  // Enter commits; Shift+Enter starts a new line for the body.
                  onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && !e.isComposing && (e.preventDefault(), e.currentTarget.form?.requestSubmit())}
                  placeholder={amend() ? "Commit message (empty keeps it)" : "Commit message"}
                  aria-label="Commit message"
                  class="max-h-40 min-h-7 min-w-0 flex-1 resize-none rounded-md border border-line-strong bg-raised px-2 py-1 text-sm leading-[1.35] outline-none placeholder:text-fg-3 focus:border-accent/60"
                />
                <Button size="sm" type="submit" disabled={!message().trim() && !amend()} loading={isBusy(`commit:${p.ws.name}`)} title={commitTitle()}>
                  <Check size={13} /> {commitLabel()}
                </Button>
              </form>
            </Show>
            <Show when={g()?.commit && (g()!.files.length || amend())}>
              <label class="mt-1.5 flex w-fit cursor-pointer items-center gap-1.5 px-1 text-xs text-fg-2 hover:text-fg">
                <input type="checkbox" class="accent-accent" checked={amend()} onChange={(e) => void toggleAmend(e.currentTarget.checked)} />
                Amend last commit
              </label>
            </Show>
            <Show when={canPull() || canPush() || g()?.remotes.length}>
              <div class="mt-2 flex gap-1.5">
                <Show when={canPull()}>
                  <Button
                    size="sm"
                    class="flex-1"
                    title={`Fast-forward to ${g()!.upstream}`}
                    loading={isBusy(`pull:${p.ws.name}`)}
                    onClick={() => void act({ type: "pull", workspace: p.ws.name }, { key: `pull:${p.ws.name}` })}
                  >
                    <ArrowDown size={13} /> {g()!.behind ? `Pull ${g()!.behind} commit${plural(g()!.behind)}` : "Pull"}
                  </Button>
                </Show>
                <Show when={canPush()}>
                  <Button size="sm" class="flex-1" loading={isBusy(`push:${p.ws.name}`)} onClick={push}>
                    <ArrowUp size={13} /> {pushed() ? `Push ${g()!.ahead} commit${plural(g()!.ahead)}` : "Push branch"}
                  </Button>
                </Show>
                <Show when={g()?.remotes.length}>
                  <Button
                    size="sm"
                    class={canPull() || canPush() ? "" : "flex-1"}
                    title="Fetch from the remote, so ahead and behind are up to date"
                    aria-label="Fetch"
                    loading={isBusy(`fetch:${p.ws.name}`)}
                    onClick={() => void act({ type: "fetch", workspace: p.ws.name }, { key: `fetch:${p.ws.name}` })}
                  >
                    <Refresh size={13} /> <span class={canPull() || canPush() ? "sr-only" : ""}>Fetch</span>
                  </Button>
                </Show>
              </div>
            </Show>
          </section>

          <Show when={g()?.base && g()!.base_ahead}>
            <section class="border-b border-line p-3">
              <Button size="sm" class="w-full" loading={isBusy(`merge_back:${p.ws.name}`)} onClick={mergeBack}>
                <Check size={13} /> Merge back into {g()!.base}
              </Button>
            </section>
          </Show>

          <Show when={g()}>
            <Stashes ws={p.ws} />
            <Commits ws={p.ws} />
          </Show>
    </>
  );
}

function FilesPanel(p: { ws: Workspace }) {
  const marks = createMemo(() => new Map<string, Mark>(p.ws.git?.files.map((f) => [f.path, fileCode(f.code, isUnstaged(f.code) ? "unstaged" : "staged")]) ?? []));
  return <FileTree ws={p.ws} marks={marks()} />;
}

function AgentsPanel(p: { ws: Workspace }) {
  return (
    <>
          <div class="flex justify-center px-3 pt-3">
            <div class="flex rounded-lg bg-hover p-0.5 text-sm" role="tablist">
              <For each={[["sessions", "Sessions", History], ["memory", "Memory", Bot]] as const}>
                {([v, label, Icon]) => (
                  <button
                    role="tab"
                    aria-selected={agentsView() === v}
                    class={cls("flex items-center gap-1 rounded-md px-2.5 py-1", agentsView() === v ? "bg-raised text-fg shadow-soft" : "text-fg-2 hover:text-fg")}
                    onClick={() => setAgentsView(v)}
                  >
                    <Icon size={12} /> {label}
                  </button>
                )}
              </For>
            </div>
          </div>
          <Show when={agentsView() === "memory"} fallback={<AgentHistory ws={p.ws} />}>
            <MemoryPanel ws={p.ws} />
          </Show>
    </>
  );
}

export function PipelineDot(p: { status: string | null }) {
  return (
    <Show when={p.status}>
      {(s) => (
        <span class="pointer-events-none absolute -right-0.5 -top-0.5 grid place-items-center rounded-full bg-panel p-[2px]" title={`Pipeline: ${s()}`}>
          <Show when={s() === "running" || s() === "pending"} fallback={<span class={cls("size-2 rounded-full", s() === "success" ? "bg-idle" : s() === "failed" ? "bg-danger" : "bg-fg-3")} />}>
            <Spinner size={9} />
          </Show>
        </span>
      )}
    </Show>
  );
}

/** The pipelines of every plugin that has some here, such as a CI service and a local runner. */
function PipelinesPanel(p: { ws: Workspace }) {
  const sources = () => pipelineSources(p.ws);
  return (
    <For each={sources()}>
      {(src) => (
        <section class="border-b border-line last:border-b-0">
          <Show when={sources().length > 1}>
            <div class="px-4 pt-3">
              <SectionTitle>{src.label(p.ws)}</SectionTitle>
            </div>
          </Show>
          <Guard what={fromPlugin(src.id, src.label(p.ws))}>
            <Dynamic component={src.view} ws={p.ws} />
          </Guard>
        </section>
      )}
    </For>
  );
}

/** The side panel: the tab picked in the rail, kept apart so one that fails leaves the others. */
function SidePanel(p: { ws: Workspace }) {
  const { current } = panelTabsOf(() => p.ws);
  const item = () => panelOf(current());
  return (
    <aside class="relative flex h-full shrink-0 flex-col border-l border-line bg-panel" style={{ width: `${panelWidth.width()}px` }}>
      <Resizer size={panelWidth} side="left" label="Side panel width" />
      <div class="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <Show when={item()} keyed>
          {(it) => (
            <Guard what={fromPlugin(it.id, it.label)}>
              <Dynamic component={it.view} ws={p.ws} />
            </Guard>
          )}
        </Show>
      </div>
    </aside>
  );
}

/** The pane that gets the focus when id closes: one next to it, else any other. */
export function WorkspaceView(p: { name: string; window: string | null }) {
  const ws = createMemo(() => state.workspaces.find((w) => w.name === p.name));
  const current = createMemo(() => ws()?.windows.find((w) => w.id === p.window) ?? null);
  const diffOf = (id: string | null | undefined) => (diffTabs()[p.name] ?? []).find((d) => diffId(d) === id);
  const diff = createMemo(() => diffOf(p.window));
  const groupFor = (id: string | null | undefined) => (id ? groupOf(p.name, id) : undefined);
  const onDiff = () => !!diff() && !groupFor(p.window);
  const shown = current;
  const agentOf = (w: Win | null | undefined) => (w?.agent ? store.agentsByKey().get(w.agent) : undefined);
  const winTitle = (w: Win) => agentOf(w)?.title ?? w.running ?? w.name;

  // Without a window in the URL, show the last one shown here, else the one that needs you, else the first agent, else the first window.
  // A window just opened is in the URL before the hub lists it: give it a moment to show up.
  // A window that was shown here and is gone has closed: there is nothing to wait for.
  // A pane that exits by itself passes the focus on like its close button does; its group is pruned by then.
  const seen = new Set<string>();
  let lastTree: Node | null = null;
  createEffect(() => {
    const w = ws();
    const c = current();
    if (c || diff()) (seen.add(p.window!), (lastTree = groupFor(p.window)?.tree ?? null));
    if (!w || c || diff()) return;
    const pickOne = () => {
      const back = backTo(w.name, p.window);
      if (back) return go({ view: "workspace", name: w.name, window: back }, true);
      const near = lastTree && p.window && nextPane(lastTree, p.window, (id) => w.windows.some((x) => x.id === id));
      if (near) return go({ view: "workspace", name: w.name, window: near }, true);
      const last = lastWindow(w.name);
      const pick =
        w.windows.find((x) => x.id === last) ??
        w.windows.find((x) => agentOf(x)?.status === "waiting") ??
        w.windows.find((x) => x.kind === "agent") ??
        w.windows[0];
      if (pick) go({ view: "workspace", name: w.name, window: pick.id }, true);
    };
    if (!p.window || isDiff(p.window) || seen.has(p.window)) return pickOne();
    const t = setTimeout(() => untrack(current) || pickOne(), 4000);
    onCleanup(() => clearTimeout(t));
  });

  /** Open a new window, or put one that is open, on an edge of target. */
  const openIn = async (kind: "agent" | "shell", target: string, edge: Side) => {
    const r = await act({ type: "new_window", workspace: p.name, kind }, { key: `new:${kind}`, quiet: true });
    if (!r.ok || !r.window) return;
    if (isDiff(target)) pinDiff(p.name, target);
    splitWith(p.name, target, r.window, edge);
    return goWhenShown(p.name, r.window);
  };
  const splitNew = (target: () => string, edge: (e?: MouseEvent) => Side): MenuItem[] => [
    ...(hasAgent() ? [{ label: agentLabel(), icon: <Bot size={14} />, run: (e?: MouseEvent) => void openIn("agent", target(), edge(e)) }] : []),
    { label: "Terminal", icon: <TermIcon size={14} />, run: (e?: MouseEvent) => void openIn("shell", target(), edge(e)) },
  ];

  const mode = () => {
    const w = shown();
    return w ? modeOf(w) : "terminal";
  };
  const setMode = (m: "chat" | "terminal", picked = true) => {
    const w = shown();
    if (!w) return;
    setModes((s) => ({ ...s, [w.id]: m }));
    if (picked) setLastAgentView(m);
  };

  // A draft for this window's agent waits in the chat's reply box, so show the chat.
  createEffect(() => {
    const d = draft();
    if (d && agentOf(current())?.key === d.agent) setMode("chat", false);
  });

  const open = (kind: "agent" | "shell") =>
    act({ type: "new_window", workspace: p.name, kind }, { key: `new:${kind}`, quiet: true }).then((r) => {
      if (r.ok && r.window) return goWhenShown(p.name, r.window);
    });

  // With the tree only, the sidebar lists the windows. Without the sidebar (hidden, or a phone) the tabs come back.
  const tabsHidden = () => tabsMode() === "tree" && showTree();
  // Alt-click opens it in a split, to the right of the focused pane; with Shift, below it.
  const openFromMenu = (kind: "agent" | "shell", e?: MouseEvent) => {
    const id = p.window;
    if (e?.altKey && id && !onDiff()) return void openIn(kind, id, e.shiftKey ? "bottom" : "right");
    void open(kind);
  };
  const newWindowMenu = (cls_: string) => (
    <MenuButton
      label="New window (c, t). Alt-click: in a split"
      icon={<Show when={isBusy("new:agent") || isBusy("new:shell")} fallback={<Plus size={15} />}><Spinner size={13} /></Show>}
      size="sm"
      class={cls_}
      items={[
        ...(hasAgent() ? [{ label: "Agent", icon: <Bot size={14} />, hint: "c", run: (e?: MouseEvent) => openFromMenu("agent", e) }] : []),
        { label: "Terminal", icon: <TermIcon size={14} />, hint: "t", run: (e?: MouseEvent) => openFromMenu("shell", e) },
      ]}
    />
  );

  const closeWorkspace = () => {
    const w = ws();
    if (w) closeWs(w);
  };

  const [renaming, setRenaming] = createSignal(false);
  const rename = (name: string) => {
    setRenaming(false);
    if (!name.trim() || name === p.name) return;
    act({ type: "rename_workspace", workspace: p.name, name }).then((r) => r.ok && r.workspace && (forgetLastWindow(p.name), go({ view: "workspace", name: r.workspace, window: p.window }, true)));
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || modalOpen() || e.metaKey) return;
    const char = layoutChar(e);
    if ((e.ctrlKey || e.altKey) && !char) return;
    const t = e.target as HTMLElement;
    if (t.closest("input,textarea,[contenteditable],.xterm")) return;
    const k = e.key;
    if (k === "c" && hasAgent()) open("agent");
    else if (k === "c") toast(noAgent(), true);
    else if (k === "t") open("shell");
    else if (k === "v" && current()?.kind === "agent") setMode(mode() === "chat" ? "terminal" : "chat");
    else if (k === "r" && mode() === "chat" && agentOf(current())) {
      const box = [...document.querySelectorAll<HTMLTextAreaElement>("[data-reply]")].find((el) => el.offsetParent);
      if (!box) return;
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
    }
    else if (k === "\\") togglePanel();
    else if (k === "f") {
      if (!showPanel()) togglePanel();
      setPanelTab("files");
      setFindFile((n) => n + 1);
    }
    else if (k === "m") {
      const a = agentOf(current());
      if (!a || a.status !== "waiting" || a.needs_permission || a.needs_trust) return;
      act({ type: "mark_done", agent: a.key });
    }
    else return;
    e.preventDefault();
  };
  const diffContent = (d: DiffTarget, close: () => void) => (
    <Switch fallback={<DiffPane target={d} onClose={close} />}>
      <Match when={d.kind === "file"}>
        <FilePane target={d} changed={!!ws()?.git?.files.some((f) => f.path === d.file)} onClose={close} />
      </Match>
      <Match when={d.kind === "session"}>
        <SessionPane target={d} onClose={close} />
      </Match>
      <Match when={tabView(d.kind)}>
        {(t) => (
          <Guard what={fromPlugin(d.kind, d.title)}>
            <Dynamic component={t().view} target={d} onClose={close} />
          </Guard>
        )}
      </Match>
    </Switch>
  );
  const windows: HostWindows = {
    list: () => ws()?.windows ?? [],
    title: winTitle,
    tip: (w) => w.command ?? winTitle(w),
    icon: (w, size, active) => <WindowIcon status={agentOf(w)?.status} icon={kindIcon(w, size)} size={size} active={active} />,
    pane: (w, focus) => <WindowPane win={w} focus={focus} />,
    move: (id, before) => moveWindow(p.name, id, before),
    close: (win, next) => {
      const w = ws();
      if (w) closeWin(w, win, next);
    },
    closeMany: (wins) => {
      const w = ws();
      if (w) closeWindows(w, wins);
    },
  };
  onMount(() => window.addEventListener("keydown", onKey));
  onCleanup(() => window.removeEventListener("keydown", onKey));

  return (
    <Show
      when={ws()}
      fallback={
        <Empty icon={<Layers size={22} />} title="This workspace is closed" class="h-full">
          <Button class="mt-4" onClick={() => go({ view: "home" })}>
            Back to workspaces
          </Button>
        </Empty>
      }
    >
      {(w) => (
        <div class="flex h-full min-h-0 flex-col">
          <header class="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-4 py-2.5 sm:px-5">
            <div class="flex min-w-0 items-center gap-2">
              <Show
                when={renaming()}
                fallback={
                  <h1 class="group flex min-w-0 items-center gap-1 truncate text-lg font-semibold tracking-[-0.01em] text-fg" onDblClick={() => setRenaming(true)}>
                    {w().name}
                    <button class="opacity-0 transition-opacity group-hover:opacity-100" onClick={() => setRenaming(true)} aria-label="Rename">
                      <Rename size={13} class="text-fg-3" />
                    </button>
                  </h1>
                }
              >
                <input
                  value={w().name}
                  ref={(el) => queueMicrotask(() => el.select())}
                  class="w-48 rounded-md border border-accent/50 bg-raised px-2 py-0.5 text-lg font-semibold outline-none"
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Enter") rename(e.currentTarget.value);
                    if (e.key === "Escape") setRenaming(false);
                  }}
                  onBlur={(e) => rename(e.currentTarget.value)}
                />
              </Show>
              <span class="hidden truncate text-sm text-fg-3 md:inline">{w().short_path}</span>
            </div>
            <Show when={w().git}>
              {(g) => (
                <div class={cls("flex items-center gap-1.5 text-sm text-fg-2", showPanel() && "lg:hidden")}>
                  <Badge>
                    <Branch size={12} /> {g().branch ?? "detached"}
                    <Show when={g().base}>
                      <span class="text-fg-3">← {g().base}</span>
                    </Show>
                  </Badge>
                  <Show when={g().dirty}>
                    <Badge tone="waiting" title="Changed files">
                      {g().dirty} changed
                    </Badge>
                  </Show>
                  <Show when={g().ahead}>
                    <Badge title="Commits to push">
                      <ArrowUp size={11} />
                      {g().ahead}
                    </Badge>
                  </Show>
                  <Show when={g().behind}>
                    <Badge title="Commits to pull">
                      <ArrowDown size={11} />
                      {g().behind}
                    </Badge>
                  </Show>
                </div>
              )}
            </Show>
            <For each={active().filter((x) => x.workspaceChip)}>{(x) => <Dynamic component={x.workspaceChip} ws={w()} />}</For>
            <Show when={w().tokens?.output ? w().tokens : null}>
              {(t) => (
                <Badge
                  title={`Tokens spent here since the workspace opened\nInput ${t().input.toLocaleString()}\nOutput ${t().output.toLocaleString()}\nCache write ${t().cache_write.toLocaleString()}\nCache read ${t().cache_read.toLocaleString()}`}
                >
                  {tokens(t().output)} out
                </Badge>
              )}
            </Show>
            <div class="ml-auto flex items-center gap-1">
              <Show when={!onDiff() && shown()?.kind === "agent" && agentOf(shown())}>
                {(a) => (
                  <div class="mr-1 flex items-center gap-2">
                    <StatusPill status={a().status} title={[a().status === "working" ? (a().tool ?? "Thinking…") : a().status === "waiting" ? a().message : null, a().model].filter(Boolean).join(" · ")} />
                    <Show when={modelName(a().model)}>
                      <span class="hidden shrink-0 text-sm text-fg-3 sm:inline" title={a().model ?? undefined}>{modelName(a().model)}</span>
                    </Show>
                    <Show when={a().status === "waiting" && !a().needs_permission && !a().needs_trust}>
                      <Button size="sm" variant="ghost" class="shrink-0" onClick={() => act({ type: "mark_done", agent: a().key })} title="Stop showing it as waiting (m)">
                        <Done size={13} /> Done
                      </Button>
                    </Show>
                    <div class="flex rounded-lg bg-hover p-0.5 text-sm">
                      <button class={cls("flex items-center gap-1 rounded-md px-2 py-1", mode() === "chat" ? "bg-raised text-fg shadow-soft" : "text-fg-2")} onClick={() => setMode("chat")} title="Chat (v)">
                        <Chat size={12} /> Chat
                      </button>
                      <button class={cls("flex items-center gap-1 rounded-md px-2 py-1", mode() === "terminal" ? "bg-raised text-fg shadow-soft" : "text-fg-2")} onClick={() => setMode("terminal")} title="Terminal (v)">
                        <TermIcon size={12} /> Terminal
                      </button>
                    </div>
                  </div>
                )}
              </Show>
              <Show when={tabsHidden()}>{newWindowMenu("hidden md:inline-grid")}</Show>
              <MenuButton
                label="Workspace actions"
                icon={<More size={16} />}
                align="right"
                items={[
                  { label: "Rename", icon: <Rename size={14} />, run: () => setRenaming(true) },
                  { label: "Agents", icon: <History size={14} />, run: showAgentHistory },
                  ...active().flatMap((x) => x.workspaceMenu?.(ws()!) ?? []),
                  { label: "Close all tabs", icon: <X size={14} />, run: () => { const w = ws(); if (w) closeAllWindows(w); } },
                  { label: "Close workspace", icon: <Trash size={14} />, danger: true, run: closeWorkspace },
                ]}
              />
              <IconButton label={focus() ? "Leave focus mode (Z)" : "Focus mode (Z)"} active={focus()} onClick={toggleFocus}>
                <Show when={focus()} fallback={<Maximize size={15} />}>
                  <Minimize size={15} />
                </Show>
              </IconButton>
            </div>
          </header>

          <TabHost
            host={p.name}
            selected={p.window}
            windows={windows}
            view={diffContent}
            splitNew={splitNew}
            rowEnd={newWindowMenu("ml-0.5 shrink-0")}
            hideRow={tabsHidden}
            onEscape={() => go({ view: "workspace", name: p.name, window: lastWindow(p.name) ?? null })}
            empty={() => (
              <Show when={w().windows.length} fallback={<OpenWorkspace path={w().path} name={w().name} start={open} busy={(k) => isBusy(`new:${k}`)} />}>
                <div class="grid flex-1 place-items-center">
                  <Spinner size={18} />
                </div>
              </Show>
            )}
            side={
              <Show when={atLeastLg()}>
                <Show when={!focus()} fallback={<Edge side="right" label="Leave focus mode (Z)" onClick={togglePanel} />}>
                  <div class="flex h-full">
                    {/* A collapsed panel keeps its edge, so a drag out brings it back. */}
                    <Show
                      when={showPanel()}
                      fallback={
                        <div class="relative">
                          <Resizer size={panelWidth} side="left" label="Side panel width" />
                        </div>
                      }
                    >
                      <SidePanel ws={w()} />
                    </Show>
                    <PanelRail ws={w()} />
                  </div>
                </Show>
              </Show>
            }
          />
        </div>
      )}
    </Show>
  );
}
