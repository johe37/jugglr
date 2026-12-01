import { For, Index, Match, Show, Switch, batch, createEffect, createMemo, createSignal, lazy, onCleanup, onMount, untrack } from "solid-js";
import { Dynamic } from "solid-js/web";
import { getJSON, type Agent, type Branches, type Commit, type GitFile, type Win, type Workspace } from "../api";
import { act, agentLabel, ask, backTo, closeAllWindows, closeWindow as closeWin, closeWindows, closeWorkspace as closeWs, draft, forgetLastWindow, go, hasAgent, isBusy, modalOpen, lastWindow, moveWindow, noAgent, openDiff, closeDiff, pinDiff, placeDiffs, type DiffTarget, diffId, diffLabel, diffTabs, goWhenShown, isDiff, setModes, startBranch, state, store, tilde, toast, viewOf } from "../store";
import { pipelineTone } from "../gitlab";
import { atLeastLg, cls, layoutChar, modelName, tokens } from "../util";
import { DiffPane } from "./ChangesReview";
import { OpenWorkspace } from "./OpenWorkspace";
import { FilePane, FileTree, setFindFile, type Mark } from "./FileView";
import { Commits, amendFor, setAmendFor } from "./Commits";
import { Stashes, askStash } from "./Stashes";
import { Conversation } from "./Conversation";
import { MemoryPanel } from "./Memory";
import { questionsOf } from "../questions";
import { AgentHistory, SessionPane, showAgentHistory } from "./AgentHistory";
import { LocalPipelines, PipelinePane, RunPane, showPipelines } from "./LocalPipelines";
import { Archive, ArrowDown, ArrowUp, Bot, Check, Columns, Grip, Hand, Done, History, More, Branch, Chat, External, File, diffIcon, Layers, Maximize, Minimize, Minus, PanelRight, Pipeline, Plus, PopOut, Refresh, Rename, Terminal as TermIcon, Trash, Undo, X } from "./icons";
import { Badge, Button, Edge, Empty, IconButton, MenuButton, Spinner, StatusPill, WindowIcon, kindIcon, SectionTitle, Resizer, type MenuItem } from "./ui";
import { focus, groupOf, movePanelTab, panelTab, panelTabs, panelWidth, pruneGroups, setPaneCommands, setPanelTab, showNav, splitWith, unsplit, updateGroup, type PanelTab, type SplitGroup, showPanel, toggleFocus, togglePanel } from "../layout";
import { MAX_PANES, edgeAt, layout, leaves, move, neighbor, nodeAt, rotate, setSizes, type Divider, type Edge as Side, type Node, type Rect, type Way } from "../splits";
import { setLastAgentView, tabsMode } from "../settings";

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

const pct = (f: number) => `${f * 100}%`;
const box = (r: Rect) => ({ left: pct(r.x), top: pct(r.y), width: pct(r.w), height: pct(r.h) });
const half = (r: Rect, e: Side): Rect =>
  e === "left" ? { ...r, w: r.w / 2 } : e === "right" ? { ...r, x: r.x + r.w / 2, w: r.w / 2 } : e === "top" ? { ...r, h: r.h / 2 } : { ...r, y: r.y + r.h / 2, h: r.h / 2 };
const sameIds = (a: string[], b: string[]) => a.join() === b.join();

function wideScreen() {
  const m = matchMedia("(min-width: 768px)");
  const [wide, setWide] = createSignal(m.matches);
  const on = () => setWide(m.matches);
  m.addEventListener("change", on);
  onCleanup(() => m.removeEventListener("change", on));
  return wide;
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

const PANEL_TAB = { git: ["Git", Branch], files: ["Files", File], agents: ["Agents", History], memory: ["Memory", Bot], ci: ["Pipelines", Pipeline] } as const satisfies Record<PanelTab, unknown>;
const [draggingTab, setDraggingTab] = createSignal<PanelTab | null>(null);

function SidePanel(p: { ws: Workspace }) {
  const g = () => p.ws.git;
  // A new branch tracks the one it was made from, like origin/main, until its first push.
  const pushed = () => !!g()?.branch && !!g()!.upstream?.endsWith(`/${g()!.branch}`);
  const canPush = () => !!g()?.branch && g()!.remotes.length > 0 && (!pushed() || g()!.ahead > 0);
  // The upstream is only fetched by the pull itself, so behind is often 0 here.
  const canPull = () => !!g()?.branch && !!g()!.upstream;
  const canOpenMr = () => state.gitlab.enabled && !p.ws.mr && pushed() && !["main", "master"].includes(g()!.branch!);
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
  const marks = createMemo(() => new Map<string, Mark>(g()?.files.map((f) => [f.path, fileCode(f.code, isUnstaged(f.code) ? "unstaged" : "staged")]) ?? []));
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
  // A workspace without a CI config has no Pipelines tab; it shows Git instead.
  const shownTab = (): PanelTab => (panelTab() === "ci" && !p.ws.ci ? "git" : panelTab());
  return (
    <aside class="relative flex h-full shrink-0 flex-col border-l border-line bg-panel" style={{ width: `${panelWidth.width()}px` }}>
      <Resizer size={panelWidth} side="left" label="Side panel width" />
      <div class="flex shrink-0 gap-1 border-b border-line px-3 py-1.5" role="tablist">
        <For each={panelTabs().filter((t) => t !== "ci" || p.ws.ci)}>
          {(tab) => (
            <button
              role="tab"
              aria-selected={shownTab() === tab}
              draggable="true"
              title="Drag to reorder"
              class={cls(
                "flex items-center gap-1.5 rounded-md px-2 py-1 text-sm",
                shownTab() === tab ? "bg-hover text-fg" : "text-fg-3 hover:text-fg",
                draggingTab() === tab && "opacity-50",
              )}
              onClick={() => setPanelTab(tab)}
              onDragStart={(e) => {
                e.dataTransfer!.effectAllowed = "move";
                e.dataTransfer!.setData("text/plain", tab);
                setDraggingTab(tab);
              }}
              onDragEnd={() => setDraggingTab(null)}
              onDragOver={(e) => {
                const from = draggingTab();
                if (!from) return;
                e.preventDefault();
                if (from === tab) return;
                const tabs = panelTabs();
                const after = tabs.indexOf(tab) > tabs.indexOf(from);
                // Move only once the pointer would still be on the dragged tab after the move, so tabs of other widths do not flip back and forth.
                const r = e.currentTarget.getBoundingClientRect();
                const width = e.currentTarget.parentElement!.querySelector<HTMLElement>(`[data-tab="${from}"]`)!.offsetWidth;
                if (after ? e.clientX > r.right - width : e.clientX < r.left + width) movePanelTab(from, after ? (tabs[tabs.indexOf(tab) + 1] ?? null) : tab);
              }}
              onDrop={(e) => e.preventDefault()}
              data-tab={tab}
            >
              <Dynamic component={PANEL_TAB[tab][1]} size={13} /> {PANEL_TAB[tab][0]}
            </button>
          )}
        </For>
      </div>
      <div class="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <Show when={shownTab() === "ci"}>
          <LocalPipelines ws={p.ws} />
        </Show>
        <Show when={shownTab() === "files"}>
          <FileTree ws={p.ws} marks={marks()} />
        </Show>
        <Show when={shownTab() === "agents"}>
          <AgentHistory ws={p.ws} />
        </Show>
        <Show when={shownTab() === "memory"}>
          <MemoryPanel ws={p.ws} />
        </Show>
        <Show when={shownTab() === "git"}>
          <Show when={p.ws.mr}>
            {(mr) => (
              <section class="border-b border-line p-3">
                <div class="mb-2 flex items-center px-1">
                  <SectionTitle>Merge request</SectionTitle>
                  <a href={mr().url} target="_blank" rel="noopener" class="ml-auto text-fg-3 hover:text-fg" title="Open in GitLab">
                    <External size={12} />
                  </a>
                </div>
                <button class="block w-full rounded-lg px-2 py-1.5 text-left hover:bg-hover" onClick={() => go({ view: "gitlab", key: mr().key })} title="Threads, pipeline and description">
                  <div class="flex items-center gap-1.5 text-base font-medium text-fg">
                    <span class="text-fg-3">!{mr().iid}</span>
                    <span class="truncate">{mr().title}</span>
                  </div>
                  <div class="mt-1 flex flex-wrap items-center gap-1.5">
                    <Show when={mr().draft}>
                      <Badge>Draft</Badge>
                    </Show>
                    <Show when={mr().pipeline}>
                      <Badge tone={pipelineTone(mr().pipeline)}>
                        <Pipeline size={11} /> {mr().pipeline}
                      </Badge>
                    </Show>
                    <Show when={mr().threads.length}>
                      <Badge tone="waiting">{mr().threads.length} open threads</Badge>
                    </Show>
                  </div>
                </button>
              </section>
            )}
          </Show>

          <Show when={g()}>
            <section class="border-b border-line p-3">
              <div class="mb-2 px-1">
                <SectionTitle>Branch</SectionTitle>
              </div>
              <div class="mb-2 px-1 text-sm">
                <button
                  class="flex max-w-full items-center gap-1.5 rounded font-mono text-fg hover:text-accent disabled:opacity-60"
                  disabled={isBusy(`switch_branch:${p.ws.name}`)}
                  onClick={switchBranch}
                  title="Switch to another branch in this checkout"
                >
                  <Branch size={12} class="shrink-0" />
                  <span class="truncate">{g()!.branch ?? `HEAD @ ${g()!.commit ?? "?"}`}</span>
                  <Show when={g()!.base}>
                    <span class="shrink-0 text-fg-3">← {g()!.base}</span>
                  </Show>
                </button>
                <Show when={g()!.base}>
                  <div class="mt-0.5 text-fg-2">
                    {g()!.base_ahead
                      ? `${g()!.base_ahead} commit${plural(g()!.base_ahead)} to merge into ${g()!.base}` + (g()!.base_behind ? `, which has ${g()!.base_behind} new` : "")
                      : `Started from ${g()!.base}. Nothing to merge yet.`}
                  </div>
                </Show>
              </div>
              <Show when={g()!.base && g()!.base_ahead}>
                <Button size="sm" class="mb-2 w-full" loading={isBusy(`merge_back:${p.ws.name}`)} onClick={mergeBack}>
                  <Check size={13} /> Merge back into {g()!.base}
                </Button>
              </Show>
              <Button size="sm" variant="secondary" class="mb-2 w-full" loading={isBusy(`switch_branch:${p.ws.name}`)} onClick={switchBranch} title="Checks out another branch in this checkout, or makes a new one here.">
                <Branch size={13} /> Switch branch…
              </Button>
              <Show when={g()!.branch}>
                <Button size="sm" variant="secondary" class="w-full" loading={isBusy(`start_branch:${p.ws.name}`)} onClick={newBranch} title={`Opens a branch in its own worktree, or makes a new one from ${g()!.branch} and starts an agent there. This checkout stays as it is.`}>
                  <Plus size={13} /> Worktree branch…
                </Button>
              </Show>
            </section>
          </Show>

          <Show when={canOpenMr()}>
            <section class="border-b border-line p-3">
              <div class="mb-2 px-1">
                <SectionTitle>Merge request</SectionTitle>
              </div>
              <Button
                size="sm"
                variant="secondary"
                class="w-full"
                loading={isBusy(`open_mr:${p.ws.name}`)}
                onClick={() =>
                  ask({
                    title: `Open a draft merge request for ${g()!.branch}?`,
                    body: "The title and description come from the commits.",
                    confirm: "Open",
                    run: () => act({ type: "open_mr", workspace: p.ws.name }, { key: `open_mr:${p.ws.name}` }),
                  })
                }
              >
                <Plus size={13} /> Open draft MR
              </Button>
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

          <Show when={g()}>
            <Stashes ws={p.ws} />
            <Commits ws={p.ws} />
          </Show>
        </Show>
      </div>
    </aside>
  );
}

/** The pane that gets the focus when id closes: one next to it, else any other. */
function nextPane(tree: Node, id: string, open: (id: string) => boolean): string | undefined {
  const ways: Way[] = ["right", "left", "down", "up"];
  return ways.map((way) => neighbor(tree, id, way)).find((x): x is string => !!x && open(x)) ?? leaves(tree).find((x) => x !== id && open(x));
}

export function WorkspaceView(p: { name: string; window: string | null }) {
  const ws = createMemo(() => state.workspaces.find((w) => w.name === p.name));
  const current = createMemo(() => ws()?.windows.find((w) => w.id === p.window) ?? null);
  const diffs = () => diffTabs()[p.name] ?? [];
  const diffOf = (id: string | null | undefined) => diffs().find((d) => diffId(d) === id);
  const winOf = (id: string | null | undefined) => ws()?.windows.find((w) => w.id === id);
  const diff = createMemo(() => diffOf(p.window));
  const groupFor = (id: string | null | undefined) => (id ? groupOf(p.name, id) : undefined);
  /** A diff tab of its own. One in a split shows in its pane instead. */
  const lone = createMemo(() => (diff() && !groupFor(p.window) ? diff() : undefined));
  const onDiff = () => !!lone();
  // A lone diff tab hides the window shown before it, so a terminal stays connected and keeps its screen.
  const shownId = createMemo<string | null>((prev) => current()?.id ?? (diff() && !onDiff() ? p.window : onDiff() ? prev : null), null);
  const shown = createMemo(() => winOf(shownId()) ?? null);
  const agentOf = (w: Win | null | undefined) => (w?.agent ? store.agentsByKey().get(w.agent) : undefined);
  const winTitle = (w: Win) => agentOf(w)?.title ?? w.running ?? w.name;
  const titleOf = (id: string) => ((w) => (w ? winTitle(w) : ((d) => (d ? diffLabel(d) : ""))(diffOf(id))))(winOf(id));
  const iconOf = (id: string, size: number, active: boolean) => {
    const w = winOf(id);
    if (w) return <WindowIcon status={agentOf(w)?.status} icon={kindIcon(w, size)} size={size} active={active} />;
    const d = diffOf(id);
    return d ? <Dynamic component={diffIcon(d)} size={size} class={cls("shrink-0", active ? "text-accent" : "text-fg-3")} /> : null;
  };
  const wide = wideScreen();

  // Windows keep the order tmux gives them; a diff tab follows the tab it was put after.
  const flatIds = createMemo(
    () => {
      const wins = (ws()?.windows ?? []).map((w) => w.id);
      const ds = diffs();
      const open = new Set([...wins, ...ds.map(diffId)]);
      const anchor = (d: DiffTarget) => (d.after === null ? null : d.after && open.has(d.after) ? d.after : undefined);
      const out: string[] = [];
      const done = new Set<string>();
      const follow = (id: string | null) => {
        for (const d of ds) {
          const k = diffId(d);
          if (done.has(k) || anchor(d) !== id) continue;
          done.add(k);
          out.push(k);
          follow(k);
        }
      };
      const add = (id: string) => {
        if (done.has(id)) return;
        done.add(id);
        out.push(id);
        follow(id);
      };
      follow(null);
      wins.forEach(add);
      ds.forEach((d) => add(diffId(d)));
      return out;
    },
    [],
    { equals: sameIds },
  );
  // A split tab sits in the tab row where its first member would be.
  const tabIds = createMemo(
    () => {
      const done = new Set<SplitGroup>();
      const out: string[] = [];
      for (const id of flatIds()) {
        const g = groupFor(id);
        if (!g) out.push(id);
        else if (!done.has(g)) (done.add(g), out.push(id));
      }
      return out;
    },
    [],
    { equals: sameIds },
  );
  /** The windows and diffs of the tab that starts with rep, in tab order. */
  const tabMembers = (rep: string) => {
    const g = groupFor(rep);
    return g ? flatIds().filter((id) => leaves(g.tree).includes(id)) : [rep];
  };
  const tabWins = (rep: string) => tabMembers(rep).flatMap((id) => winOf(id) ?? []);
  const repOf = (id: string) => {
    const g = groupFor(id);
    return g ? (flatIds().find((x) => leaves(g.tree).includes(x)) ?? id) : id;
  };
  const goTab = (rep: string) => go({ view: "workspace", name: p.name, window: groupFor(rep)?.focus ?? rep });
  /** Move a tab, all it holds, before another tab, or last. Diff tabs take their new places at once; windows move in tmux. */
  const moveTab = async (rep: string, before: string | null) => {
    const reps = tabIds().filter((r) => r !== rep);
    const at = before ? reps.indexOf(before) : -1;
    reps.splice(at < 0 ? reps.length : at, 0, rep);
    const flat = reps.flatMap(tabMembers);
    placeDiffs(p.name, Object.fromEntries(flat.flatMap((id, i) => (isDiff(id) ? [[id, i ? flat[i - 1] : null]] : []))));
    const mine = tabMembers(rep);
    const next = flat.slice(flat.indexOf(mine[mine.length - 1]) + 1).find((id) => !isDiff(id)) ?? null;
    for (const w of tabWins(rep)) await moveWindow(p.name, w.id, next);
  };
  /** Put id on an edge of target. A preview diff gets pinned, so the next preview does not replace it in the split. */
  const joinSplit = (target: string, id: string, edge: Side) => {
    for (const x of [target, id]) if (isDiff(x)) pinDiff(p.name, x);
    return splitWith(p.name, target, id, edge);
  };
  createEffect(() => {
    const w = ws();
    if (w) pruneGroups(w.name, new Set([...w.windows.map((x) => x.id), ...diffs().map(diffId)]));
  });

  let tabs: HTMLDivElement | undefined;
  let nav: HTMLElement | undefined;
  let area: HTMLDivElement | undefined;
  let loneEl: HTMLDivElement | undefined;
  // A plain mouse wheel only scrolls vertically; the tab row only scrolls sideways.
  const wheelTabs = (e: WheelEvent) => {
    if (!tabs || e.deltaX || tabs.scrollWidth <= tabs.clientWidth) return;
    e.preventDefault();
    tabs.scrollLeft += e.deltaY;
  };
  createEffect(() => {
    p.window;
    ws()?.windows.length;
    requestAnimationFrame(() =>
      tabs?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" }),
    );
  });

  // Drag a tab to move its window. A mouse drags once it moves a little.
  // A finger must hold the tab still first, because a finger that moves scrolls the tab row.
  // The tab follows the pointer and the others slide aside; positions are measured once, at the start.
  type Drag = { id: string; from: number; ids: string[]; lefts: number[]; widths: number[]; gap: number; x: number; scroll: number; slot?: number };
  const [drag, setDrag] = createSignal<Drag | null>(null);
  /** A tab or a pane on its way to a split: drop on a pane's edge to put it there, or on the tab row to give it its own tab. */
  type Drop = { target: string; edge: Side } | { before: string | null; at: number } | null;
  const [carry, setCarry] = createSignal<{ id: string; x: number; y: number; drop: Drop } | null>(null);
  const [dx, setDx] = createSignal(0);
  const [settling, setSettling] = createSignal(false);
  let press: { id: string; x: number; pointer: number; touch: boolean; timer?: number } | null = null;
  let dragged = false;
  // Pointer moves only store the position; one frame loop scrolls the row and moves the tab.
  let pointerX = 0;
  let pointerY = 0;
  let frame = 0;
  /** The tab under a dragged tab, and since when: held there, it opens, so you can drop on its content. */
  let hover = { k: -1, at: 0, done: false };

  /** Where the dragged tab lands, as an index among the other tabs. */
  const slot = createMemo(() => {
    const d = drag();
    if (!d) return -1;
    if (d.slot !== undefined) return d.slot;
    // A neighbour gives way once the dragged tab's leading edge passes its middle.
    const left = d.lefts[d.from] + dx();
    const right = left + d.widths[d.from];
    let t = d.from;
    d.ids.forEach((_, k) => {
      const mid = d.lefts[k] + d.widths[k] / 2;
      if (k < d.from && left < mid) t--;
      if (k > d.from && right > mid) t++;
    });
    return t;
  });
  const shiftOf = (id: string) => {
    const d = drag();
    if (!d || carry()) return 0;
    const k = d.ids.indexOf(id);
    if (k === d.from) return dx();
    const t = slot();
    const s = d.widths[d.from] + d.gap;
    if (k > d.from && k <= t) return -s;
    if (k < d.from && k >= t) return s;
    return 0;
  };

  const unlisten = () => {
    window.removeEventListener("pointermove", onDragMove);
    window.removeEventListener("pointerup", onDragUp);
    window.removeEventListener("pointercancel", onDragCancel);
    window.removeEventListener("touchmove", stopScroll);
    window.removeEventListener("keydown", onDragKey, true);
  };
  const endPress = () => {
    if (press?.timer) clearTimeout(press.timer);
    press = null;
    cancelAnimationFrame(frame);
    unlisten();
    setDrag(null);
    setCarry(null);
    setSettling(false);
    setDx(0);
    // The click that follows the drop must not select the tab.
    setTimeout(() => (dragged = false));
  };
  const begin = () => {
    if (!press || !tabs) return;
    const row = tabs.getBoundingClientRect();
    const els = [...tabs.querySelectorAll<HTMLElement>("[data-win]")];
    const rects = els.map((el) => el.getBoundingClientRect());
    const lefts = rects.map((r) => r.left - row.left + tabs!.scrollLeft);
    const widths = rects.map((r) => r.width);
    const ids = els.map((el) => el.dataset.win!);
    const from = ids.indexOf(press.id);
    if (from < 0) return;
    dragged = true;
    const gap = ids.length > 1 ? lefts[1] - lefts[0] - widths[0] : 0;
    setDx(0);
    setDrag({ id: press.id, from, ids, lefts, widths, gap, x: press.x, scroll: tabs.scrollLeft });
    pointerX = press.x;
    hover = { k: -1, at: 0, done: false };
    frame = requestAnimationFrame(tick);
  };
  const EDGE = 48;
  const tick = () => {
    const d = drag();
    if (!d || settling() || !tabs) return;
    const r = tabs.getBoundingClientRect();
    // Pulled down out of the row, a lone window's tab drops into a split instead.
    if (nav && pointerY > nav.getBoundingClientRect().bottom + 6 && !groupFor(d.id)) {
      setDx(0);
      setCarry({ id: d.id, x: pointerX, y: pointerY, drop: paneDrop(pointerX, pointerY, d.id) });
    } else {
      setCarry(null);
      // Faster the closer the pointer is to the edge, up to 16px a frame.
      const into = (gap: number) => 16 * Math.min(1, Math.max(0, (EDGE - gap) / EDGE));
      tabs.scrollLeft += into(r.right - pointerX) - into(pointerX - r.left);
      follow(pointerX);
      const x = pointerX - r.left + tabs.scrollLeft;
      const k = pointerY >= r.top && pointerY < r.bottom ? d.ids.findIndex((_, k) => k !== d.from && d.lefts[k] <= x && x < d.lefts[k] + d.widths[k]) : -1;
      if (k !== hover.k) hover = { k, at: performance.now(), done: false };
      else if (k >= 0 && !hover.done && performance.now() - hover.at > 400) {
        hover.done = true;
        goTab(d.ids[k]);
      }
    }
    frame = requestAnimationFrame(tick);
  };
  const follow = (x: number) => {
    const d = drag()!;
    const end = d.lefts[d.lefts.length - 1] + d.widths[d.widths.length - 1];
    const raw = x - d.x + tabs!.scrollLeft - d.scroll;
    setDx(Math.min(Math.max(raw, -d.lefts[d.from]), end - d.widths[d.from] - d.lefts[d.from]));
  };
  /** Slide the tab into its place, then move the window there. */
  const drop = (keep: boolean) => {
    const d = drag();
    if (!d || settling()) return endPress();
    cancelAnimationFrame(frame);
    unlisten();
    const t = keep ? slot() : d.from;
    const left = t > d.from ? d.lefts[t] + d.widths[t] - d.widths[d.from] : t < d.from ? d.lefts[t] : d.lefts[d.from];
    const before = d.ids.filter((id) => id !== d.id)[t] ?? null;
    batch(() => {
      setDrag({ ...d, slot: t });
      setSettling(true);
      setDx(left - d.lefts[d.from]);
    });
    setTimeout(() => {
      if (drag()?.id !== d.id) return;
      batch(() => {
        if (t !== d.from) void moveTab(d.id, before);
        endPress();
      });
    }, 160);
  };
  const onDragMove = (e: PointerEvent) => {
    if (!press || e.pointerId !== press.pointer || settling()) return;
    pointerX = e.clientX;
    pointerY = e.clientY;
    if (!drag()) {
      const moved = Math.abs(e.clientX - press.x);
      if (press.touch && moved > 8) endPress();
      else if (!press.touch && moved > 5) begin();
    }
  };
  const onDragUp = (e: PointerEvent) => {
    if (!press || e.pointerId !== press.pointer) return;
    const c = carry();
    if (c && drag()) {
      const at = c.drop;
      if (at && "target" in at && joinSplit(at.target, c.id, at.edge)) go({ view: "workspace", name: p.name, window: c.id });
      endPress();
    } else if (drag()) drop(true);
    else endPress();
  };
  const onDragCancel = () => (drag() ? drop(false) : endPress());
  const stopScroll = (e: TouchEvent) => drag() && e.preventDefault();
  const onDragKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !drag()) return;
    e.preventDefault();
    e.stopPropagation();
    drop(false);
  };
  const onTabDown = (e: PointerEvent, id: string) => {
    if (e.button !== 0 || (e.target as Element).closest("button") || settling()) return;
    endPress();
    const touch = e.pointerType === "touch";
    press = { id, x: e.clientX, pointer: e.pointerId, touch };
    if (touch) press.timer = window.setTimeout(begin, 400);
    window.addEventListener("pointermove", onDragMove);
    window.addEventListener("pointerup", onDragUp);
    window.addEventListener("pointercancel", onDragCancel);
    window.addEventListener("touchmove", stopScroll, { passive: false });
    window.addEventListener("keydown", onDragKey, true);
  };
  onCleanup(endPress);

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

  const shownGroup = () => groupFor(shownId());
  const tree = createMemo<Node | null>(() => {
    const id = shownId();
    return id ? (shownGroup()?.tree ?? { leaf: id }) : null;
  });
  const paneIds = createMemo(() => (tree() ? leaves(tree()!) : []), [], { equals: sameIds });
  // A phone has room for one pane: the focused one.
  const solo = () => {
    const g = shownGroup();
    return g?.max ?? (g && !wide() ? shownId() : null);
  };
  const view = createMemo(() => {
    const t = tree();
    if (!t) return { panes: [], dividers: [] };
    const one = solo();
    return layout(one ? { leaf: one } : t);
  });
  const paneEl = (id: string) => area?.querySelector<HTMLElement>(`[data-pane="${CSS.escape(id)}"]`);
  const focusPane = (id: string) => id !== p.window && go({ view: "workspace", name: p.name, window: id }, true);
  /** From the keyboard: a chat pane takes the keys from the terminal that had them. A terminal focuses itself. */
  const focusPaneKey = (id: string) => {
    focusPane(id);
    requestAnimationFrame(() => {
      const el = paneEl(id);
      if (el && !el.contains(document.activeElement)) el.focus();
    });
  };
  createEffect(() => {
    const id = shownId();
    const g = shownGroup();
    if (!id || !g || onDiff()) return;
    if (g.focus !== id || (g.max && g.max !== id)) updateGroup(p.name, id, (x) => ({ ...x, focus: id, max: x.max === id ? id : undefined }));
  });
  const toggleMax = (id: string) => updateGroup(p.name, id, (g) => ({ ...g, focus: id, max: g.max ? undefined : id }));

  const [resizing, setResizing] = createSignal(false);
  /** Drag a line between panes. Each pane keeps at least 80px. */
  const startResize = (e: PointerEvent, d: Divider) => {
    const id = shownId();
    const g = shownGroup();
    const node = g && nodeAt(g.tree, d.path);
    if (e.button !== 0 || !id || !area || !node || "leaf" in node) return;
    e.preventDefault();
    const rect = area.getBoundingClientRect();
    const row = d.dir === "row";
    const span = row ? d.group.w * rect.width : d.group.h * rect.height;
    const start = row ? e.clientX : e.clientY;
    const sizes = [...node.sizes];
    const pair = sizes[d.index] + sizes[d.index + 1];
    const min = Math.min(pair / 2, 80 / span);
    const onMove = (ev: PointerEvent) => {
      const a = Math.min(pair - min, Math.max(min, sizes[d.index] + ((row ? ev.clientX : ev.clientY) - start) / span));
      const next = [...sizes];
      next[d.index] = a;
      next[d.index + 1] = pair - a;
      updateGroup(p.name, id, (x) => ({ ...x, tree: setSizes(x.tree, d.path, next) }));
    };
    const up = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", up);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      setResizing(false);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", up);
    document.body.style.cursor = row ? "col-resize" : "row-resize";
    document.body.style.userSelect = "none";
    setResizing(true);
  };
  const evenSizes = (d: Divider) => {
    const id = shownId();
    const node = id && tree() && nodeAt(tree()!, d.path);
    if (id && node && !("leaf" in node)) updateGroup(p.name, id, (x) => ({ ...x, tree: setSizes(x.tree, d.path, node.children.map(() => 1)) }));
  };

  const inside = (r: DOMRect, x: number, y: number) => x >= r.left && x < r.right && y >= r.top && y < r.bottom;
  /** The panes on screen: a lone diff tab is one pane that fills its area. */
  const dropPanes = () => (onDiff() ? [{ id: p.window!, x: 0, y: 0, w: 1, h: 1 }] : view().panes);
  /** The pane edge under the pointer, for the window or diff id. Not its own pane, and not a full split it is not in. */
  const paneDrop = (x: number, y: number, id: string): Drop => {
    const rect = (onDiff() ? loneEl : area)?.getBoundingClientRect();
    if (!rect?.width || !inside(rect, x, y)) return null;
    const fx = (x - rect.left) / rect.width;
    const fy = (y - rect.top) / rect.height;
    const pane = dropPanes().find((r) => fx >= r.x && fx < r.x + r.w && fy >= r.y && fy < r.y + r.h);
    if (!pane || pane.id === id || !(winOf(pane.id) || diffOf(pane.id))) return null;
    if (!paneIds().includes(id) && paneIds().length >= MAX_PANES) return null;
    return { target: pane.id, edge: edgeAt((fx - pane.x) / pane.w, (fy - pane.y) / pane.h) };
  };
  const rowDrop = (x: number, y: number): Drop => {
    if (!nav || !tabs || !inside(nav.getBoundingClientRect(), x, y)) return null;
    const els = [...tabs.querySelectorAll<HTMLElement>("[data-win]")];
    const next = els.find((el) => {
      const r = el.getBoundingClientRect();
      return r.left + r.width / 2 > x;
    });
    const edge = next ? next.getBoundingClientRect().left - 3 : (els.at(-1)?.getBoundingClientRect().right ?? 0) + 3;
    return { before: next?.dataset.win ?? null, at: edge - nav.getBoundingClientRect().left };
  };
  const zone = () => {
    const at = carry()?.drop;
    if (!at || !("target" in at)) return null;
    const r = dropPanes().find((x) => x.id === at.target);
    return r ? half(r, at.edge) : null;
  };
  /** Drag a pane by its header: onto another pane's edge, or onto the tab row. */
  const startPaneDrag = (e: PointerEvent, id: string) => {
    if (e.button !== 0 || (e.target as Element).closest("button")) return;
    e.preventDefault();
    const x0 = e.clientX;
    const y0 = e.clientY;
    let on = false;
    const onMove = (ev: PointerEvent) => {
      if (!on && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
      on = true;
      setCarry({ id, x: ev.clientX, y: ev.clientY, drop: paneDrop(ev.clientX, ev.clientY, id) ?? rowDrop(ev.clientX, ev.clientY) });
    };
    const stop = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("keydown", key, true);
      document.body.style.userSelect = "";
      setCarry(null);
    };
    const up = () => {
      const at = carry()?.drop;
      stop();
      if (!at) return;
      if ("target" in at) updateGroup(p.name, id, (g) => ({ ...g, tree: move(g.tree, id, at.target, at.edge), focus: id }));
      else {
        unsplit(p.name, id);
        void moveTab(id, at.before);
      }
      focusPane(id);
    };
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopPropagation();
      stop();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", up);
    window.addEventListener("keydown", key, true);
    document.body.style.userSelect = "none";
  };

  const splitMenus = new Map<string, (below: boolean) => void>();
  createEffect(() => {
    const g = shownGroup();
    const id = shownId();
    if (!id || onDiff()) return setPaneCommands(null);
    const openMenu = (below: boolean) => () => {
      const menu = splitMenus.get(repOf(id));
      if (menu) menu(below);
      else toast(`A tab holds at most ${MAX_PANES} windows.`, true);
    };
    const opens = {
      s: { label: "Open in a split to the right", keys: "s", run: openMenu(false) },
      S: { label: "Open in a split below", keys: "S", run: openMenu(true) },
    };
    if (!g) return setPaneCommands(opens);
    const to = (way: Way) => () => {
      const n = neighbor(g.tree, id, way);
      if (n) focusPaneKey(n);
    };
    const left = { label: "Pane to the left", keys: "h", run: to("left") };
    const down = { label: "Pane below", keys: "j", run: to("down") };
    const up = { label: "Pane above", keys: "k", run: to("up") };
    const right = { label: "Pane to the right", keys: "l", run: to("right") };
    setPaneCommands({
      ...opens,
      h: left,
      j: down,
      k: up,
      l: right,
      ArrowLeft: left,
      ArrowDown: down,
      ArrowUp: up,
      ArrowRight: right,
      r: { label: "Rotate the split", keys: "r", run: () => updateGroup(p.name, id, (x) => ({ ...x, tree: rotate(x.tree, id) })) },
      "!": { label: "Move the pane to its own tab", keys: "!", run: () => unsplit(p.name, id) },
      M: { label: g.max ? "Restore the pane" : "Maximize the pane", keys: "M", run: () => toggleMax(id) },
    });
  });
  onCleanup(() => setPaneCommands(null));

  /** Open a new window, or put one that is open, on an edge of target. */
  const openIn = async (kind: "agent" | "shell", target: string, edge: Side) => {
    const r = await act({ type: "new_window", workspace: p.name, kind }, { key: `new:${kind}`, quiet: true });
    if (!r.ok || !r.window) return;
    joinSplit(target, r.window, edge);
    return goWhenShown(p.name, r.window);
  };
  const splitItems = (rep: string, below: () => boolean): MenuItem[] => {
    const target = () => groupFor(rep)?.focus ?? rep;
    const edge = (e?: MouseEvent): Side => (e?.shiftKey || below() ? "bottom" : "right");
    const others = tabIds().filter((id) => id !== rep && !groupFor(id));
    return [
      ...(hasAgent() ? [{ label: agentLabel(), icon: <Bot size={14} />, run: (e?: MouseEvent) => void openIn("agent", target(), edge(e)) }] : []),
      { label: "Terminal", icon: <TermIcon size={14} />, run: (e) => void openIn("shell", target(), edge(e)) },
      ...others.map((id, i) => ({
        section: i ? undefined : "Open tabs",
        label: titleOf(id),
        icon: iconOf(id, 14, false),
        run: (e?: MouseEvent) => joinSplit(target(), id, edge(e)) && go({ view: "workspace", name: p.name, window: id }),
      })),
    ];
  };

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

  /** A pane that closes passes the focus to a pane next to it. */
  const closeWindow = (win: Win) => {
    const w = ws();
    if (!w) return;
    const g = groupFor(win.id);
    const next = g && win.id === p.window ? nextPane(g.tree, win.id, () => true) : undefined;
    closeWin(w, win, next);
  };
  /** A diff pane that closes passes the focus on too. */
  const closeDiffTab = (id: string) => {
    const g = groupFor(id);
    const next = g && id === p.window ? nextPane(g.tree, id, (x) => !!(winOf(x) || diffOf(x))) : undefined;
    closeDiff(p.name, id);
    if (next) go({ view: "workspace", name: p.name, window: next }, true);
  };
  const closeTab = (rep: string) => {
    const w = ws();
    const wins = tabWins(rep);
    const ds = tabMembers(rep).filter(isDiff);
    if (!wins.length) return ds.forEach(closeDiffTab);
    if (!w) return;
    ds.forEach((id) => closeDiff(p.name, id));
    if (wins.length === 1) closeWindow(wins[0]);
    else closeWindows(w, wins);
  };

  // With the tree only, the sidebar lists the windows. Without the sidebar (hidden, or a phone) the tabs come back.
  const tabsHidden = () => tabsMode() === "tree" && showNav();
  // Alt-click opens it in a split, to the right of the focused pane; with Shift, below it.
  const openFromMenu = (kind: "agent" | "shell", e?: MouseEvent) => {
    const id = shownId();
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
    if (e.ctrlKey && !char) return;
    const t = e.target as HTMLElement;
    if (t.closest("input,textarea,[contenteditable],.xterm")) return;
    const ids = tabIds();
    const i = p.window ? ids.indexOf(repOf(p.window)) : -1;
    const alt = e.altKey && !char;
    const k = alt ? e.code.replace(/^Digit/, "") : e.key;
    if (alt && e.shiftKey && (k === "ArrowLeft" || k === "ArrowRight")) {
      const j = k === "ArrowLeft" ? i - 1 : i + 1;
      if (i >= 0 && j >= 0 && j < ids.length) void moveTab(ids[i], k === "ArrowLeft" ? ids[j] : (ids[j + 1] ?? null));
    } else if (alt && /^[1-9]$/.test(k)) {
      const rep = ids[+k - 1];
      if (rep) goTab(rep);
    } else if (alt) return;
    else if (k === "]" && ids.length) goTab(ids[(i + 1) % ids.length]);
    else if (k === "[" && ids.length) goTab(ids[((i < 0 ? ids.length : i) - 1 + ids.length) % ids.length]);
    else if (k === "c" && hasAgent()) open("agent");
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
      if (!a || a.status !== "waiting" || a.needs_permission) return;
      act({ type: "mark_done", agent: a.key });
    }
    else return;
    e.preventDefault();
  };
  const diffContent = (d: DiffTarget) => (
    <Switch fallback={<DiffPane target={d} onClose={() => closeDiffTab(diffId(d))} />}>
      <Match when={d.kind === "file"}>
        <FilePane target={d} changed={!!ws()?.git?.files.some((f) => f.path === d.file)} onClose={() => closeDiffTab(diffId(d))} />
      </Match>
      <Match when={d.kind === "session"}>
        <SessionPane target={d} onClose={() => closeDiffTab(diffId(d))} />
      </Match>
      <Match when={d.kind === "pipeline"}>
        <PipelinePane target={d} onClose={() => closeDiffTab(diffId(d))} />
      </Match>
      <Match when={d.kind === "run"}>
        <RunPane target={d} onClose={() => closeDiffTab(diffId(d))} />
      </Match>
    </Switch>
  );
  const dropZone = () => (
    <Show when={carry()}>
      <div class="absolute inset-0 z-20">
        <Show when={zone()}>{(z) => <div class="absolute rounded-md border-2 border-accent bg-accent/15 transition-all duration-100" style={box(z())} />}</Show>
      </div>
    </Show>
  );
  onMount(() => window.addEventListener("keydown", onKey));
  onCleanup(() => window.removeEventListener("keydown", onKey));

  return (
    <Show
      when={ws()}
      fallback={
        <Empty icon={<Layers size={22} />} title="This workspace is closed" class="h-full">
          <Button class="mt-4" onClick={() => go({ view: "agents" })}>
            Back to agents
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
                    <Show when={a().status === "waiting" && !a().needs_permission}>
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
                  ...(ws()?.ci ? [{ label: "Local pipelines", icon: <Pipeline size={14} />, run: showPipelines }] : []),
                  { label: "Close all tabs", icon: <X size={14} />, run: () => { const w = ws(); if (w) closeAllWindows(w); } },
                  { label: "Close workspace", icon: <Trash size={14} />, danger: true, run: closeWorkspace },
                ]}
              />
              <IconButton label={focus() ? "Leave focus mode (Z)" : "Focus mode (Z)"} active={focus()} onClick={toggleFocus}>
                <Show when={focus()} fallback={<Maximize size={15} />}>
                  <Minimize size={15} />
                </Show>
              </IconButton>
              <IconButton label={showPanel() ? "Hide the side panel (\\)" : "Show the side panel (\\)"} active={showPanel()} onClick={togglePanel} class="hidden lg:inline-grid">
                <PanelRight size={15} />
              </IconButton>
            </div>
          </header>

          <nav
            ref={nav}
            class={cls("relative flex items-center gap-1.5 border-b border-line bg-panel/60 px-2 py-0.5 sm:px-3", tabsHidden() && "md:hidden")}
          >
            <Show when={((d) => d && "at" in d && d)(carry()?.drop)}>
              {(d) => <span class="pointer-events-none absolute inset-y-1.5 z-20 w-0.5 rounded-full bg-accent" style={{ left: `${d().at}px` }} />}
            </Show>
            <div
              ref={tabs}
              class="flex min-w-0 items-center gap-1.5 overflow-x-auto overflow-y-hidden py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              // Like Chrome: tabs share one width, which only shrinks when the row is full.
              style={{ flex: `0 1 calc(${tabIds().length} * 13.375rem - 0.375rem)` }}
              role="tablist"
              onWheel={wheelTabs}
            >
              <For each={tabIds()}>
                {(rep, i) => {
                  const members = () => tabMembers(rep);
                  const split = () => members().length > 1;
                  // The tab shows its focused member; a lone tab is that member.
                  const top = () => ((f) => (f && members().includes(f) ? f : members()[0]))(groupFor(rep)?.focus);
                  const win = () => winOf(top());
                  const d = () => (split() ? undefined : diffOf(rep));
                  const active = () => members().includes(p.window ?? "");
                  const lifted = () => drag()?.id === rep;
                  let below = false;
                  return (
                    <Show when={win() || diffOf(top())}>
                      <div
                        role="tab"
                        aria-selected={active()}
                        data-win={rep}
                        class={cls(
                          "group relative flex h-8 min-w-28 max-w-52 flex-[1_1_0%] cursor-pointer select-none items-center gap-2 rounded-lg border pl-2.5 pr-1.5 text-base",
                          d() && "border-dashed",
                          active() || lifted()
                            ? cls("border-line-strong bg-raised text-fg", lifted() ? cls("z-10 cursor-grabbing shadow-lg", carry() && "opacity-50") : "shadow-soft")
                            : "border-line bg-raised/40 text-fg-2 hover:border-line-strong hover:bg-raised/80 hover:text-fg",
                          !drag() ? "transition-colors" : cls("will-change-transform", !lifted() && "transition-transform duration-150 ease-out"),
                          lifted() && settling() && "transition-transform duration-150 ease-out",
                        )}
                        style={{ transform: drag() ? `translateX(${shiftOf(rep)}px)` : undefined }}
                        onPointerDown={(e) => onTabDown(e, rep)}
                        onContextMenu={(e) => drag() && e.preventDefault()}
                        onClick={() => dragged || goTab(rep)}
                        onDblClick={() => d() && pinDiff(p.name, rep)}
                        onAuxClick={(e) => e.button === 1 && closeTab(rep)}
                        title={`${split() ? members().map(titleOf).join(" · ") : (win()?.command ?? ((x) => (x?.commit ? `${x.commit.short} ${x.commit.title}` : x?.title))(d()))} · Alt+${i() + 1}`}
                      >
                        <Show when={split()} fallback={iconOf(rep, 14, active())}>
                          <span class="flex shrink-0 items-center gap-0.5">
                            <For each={members()}>{(x) => iconOf(x, 12, active() && x === top())}</For>
                          </span>
                        </Show>
                        <span class={cls("min-w-0 flex-1 truncate", d()?.preview && "italic")}>{titleOf(top())}</span>
                        <Show when={!split() && win() && diffs().find((x) => diffId(x) === backTo(p.name, rep))}>
                          {(back) => (
                            <button
                              class="flex h-5 min-w-0 max-w-[6rem] items-center gap-1 rounded bg-hover px-1.5 text-xs text-fg-3 hover:bg-accent/15 hover:text-accent"
                              title={`Opened from ${diffLabel(back())}: go back to it. Closing this window goes back too.`}
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => {
                                e.stopPropagation();
                                go({ view: "workspace", name: p.name, window: diffId(back()) });
                              }}
                            >
                              <Undo size={11} class="shrink-0" />
                              <span class="truncate">{diffLabel(back())}</span>
                            </button>
                          )}
                        </Show>
                        <Show when={members().length < MAX_PANES}>
                          <span class="hidden shrink-0 md:group-hover:block has-[[aria-expanded=true]]:block" onClick={(e) => e.stopPropagation()}>
                            <MenuButton
                              label="Split: open next to it. Shift-click: below it"
                              icon={<Columns size={12} />}
                              size="sm"
                              class="size-5! rounded! text-fg-3"
                              onOpen={(e) => (below = e.shiftKey)}
                              control={(open) => {
                                const menu = (b: boolean) => open(new MouseEvent("click", { shiftKey: b }));
                                splitMenus.set(rep, menu);
                                onCleanup(() => splitMenus.get(rep) === menu && splitMenus.delete(rep));
                              }}
                              items={splitItems(rep, () => below)}
                            />
                          </span>
                        </Show>
                        <button
                          class={cls(
                            "grid size-5 shrink-0 place-items-center rounded text-fg-3 hover:bg-hover hover:text-fg group-hover:opacity-100",
                            active() ? "opacity-60" : "opacity-0",
                          )}
                          onClick={(e) => {
                            e.stopPropagation();
                            closeTab(rep);
                          }}
                          aria-label={split() ? "Close the tab" : d() ? "Close diff" : "Close window"}
                        >
                          <X size={12} />
                        </button>
                        <Show when={active()}>
                          <span class="absolute inset-x-3 -bottom-px h-[2px] rounded-full bg-accent" />
                        </Show>
                      </div>
                    </Show>
                  );
                }}
              </For>
            </div>
            {newWindowMenu("ml-0.5 shrink-0")}
          </nav>

          <div class="flex min-h-0 flex-1">
            <main class="flex min-w-0 flex-1 flex-col">
              <Show when={lone()} keyed>
                {(d) => (
                  <div
                    ref={loneEl}
                    class="relative min-h-0 flex-1"
                    onKeyDown={(e) => {
                      if (e.key !== "Escape" || e.defaultPrevented || (e.target as HTMLElement).closest("input,textarea")) return;
                      e.preventDefault();
                      go({ view: "workspace", name: p.name, window: lastWindow(p.name) ?? null });
                    }}
                  >
                    {diffContent(d)}
                    {dropZone()}
                  </div>
                )}
              </Show>
              <Show
                when={shown() || diffOf(shownId())}
                fallback={
                  <Show when={!onDiff()}>
                    <Show when={w().windows.length} fallback={<OpenWorkspace path={w().path} name={w().name} start={open} busy={(k) => isBusy(`new:${k}`)} />}>
                      <div class="grid flex-1 place-items-center">
                        <Spinner size={18} />
                      </div>
                    </Show>
                  </Show>
                }
              >
                {(_) => (
                  <div class={cls("flex min-h-0 flex-1 flex-col", onDiff() && "hidden")}>
                    <Show when={shownGroup() && !wide()}>
                      <div class="flex shrink-0 gap-1 overflow-x-auto border-b border-line bg-panel px-2 py-1" role="tablist" aria-label="Panes">
                        <For each={paneIds()}>
                          {(id) => {
                            return (
                              <button
                                role="tab"
                                aria-selected={id === shownId()}
                                class={cls("flex h-6 min-w-0 max-w-40 items-center gap-1.5 rounded-md px-2 text-xs", id === shownId() ? "bg-raised text-fg shadow-soft" : "text-fg-3")}
                                onClick={() => focusPaneKey(id)}
                              >
                                {iconOf(id, 12, id === shownId())}
                                <span class="truncate">{titleOf(id)}</span>
                              </button>
                            );
                          }}
                        </For>
                      </div>
                    </Show>
                    <div ref={area} class="relative min-h-0 flex-1">
                      <For each={paneIds()}>
                        {(id) => {
                          const rect = () => view().panes.find((r) => r.id === id);
                          const pw = () => ws()?.windows.find((x) => x.id === id);
                          const focused = () => id === shownId();
                          const keys = () => focused() && !onDiff();
                          const tool = "grid size-5 shrink-0 place-items-center rounded text-fg-3 hover:bg-hover hover:text-fg";
                          return (
                            <div
                              data-pane={id}
                              tabIndex={-1}
                              class={cls("absolute flex flex-col outline-none", !rect() && "hidden")}
                              style={rect() ? box(rect()!) : undefined}
                              onPointerDown={() => focusPane(id)}
                            >
                              <Show when={shownGroup() && wide()}>
                                <div
                                  class={cls(
                                    "flex h-6 shrink-0 cursor-grab select-none items-center gap-1.5 border-b pl-1 pr-0.5 text-xs",
                                    focused() ? "border-accent/40 bg-accent/10 text-fg" : "border-line bg-panel text-fg-3",
                                  )}
                                  onPointerDown={(e) => startPaneDrag(e, id)}
                                  onDblClick={(e) => !(e.target as Element).closest("button") && toggleMax(id)}
                                  title="Drag to move it. Drop it on the tab row for its own tab."
                                >
                                  <Grip size={12} class="shrink-0 text-fg-3" />
                                  {iconOf(id, 12, focused())}
                                  <span class="min-w-0 flex-1 truncate">{titleOf(id)}</span>
                                  <button class={cls(tool, "ml-auto")} onClick={() => toggleMax(id)} aria-label={shownGroup()?.max ? "Restore (Ctrl . M)" : "Maximize (Ctrl . M)"} title={shownGroup()?.max ? "Restore (Ctrl . M)" : "Maximize (Ctrl . M)"}>
                                    <Show when={shownGroup()?.max} fallback={<Maximize size={11} />}>
                                      <Minimize size={11} />
                                    </Show>
                                  </button>
                                  <button class={tool} onClick={() => unsplit(p.name, id)} aria-label="Move to its own tab (Ctrl . !)" title="Move to its own tab (Ctrl . !)">
                                    <PopOut size={11} />
                                  </button>
                                  <button class={tool} onClick={() => (pw() ? closeWindow(pw()!) : closeDiffTab(id))} aria-label="Close" title="Close">
                                    <X size={11} />
                                  </button>
                                </div>
                              </Show>
                              <div class="min-h-0 flex-1">
                                <Show
                                  when={pw()}
                                  fallback={
                                    <Show
                                      when={diffOf(id)}
                                      keyed
                                      fallback={
                                        <div class="grid h-full place-items-center">
                                          <Spinner size={16} />
                                        </div>
                                      }
                                    >
                                      {(d) => diffContent(d)}
                                    </Show>
                                  }
                                >
                                  {(x) => <WindowPane win={x()} focus={keys()} />}
                                </Show>
                              </div>
                            </div>
                          );
                        }}
                      </For>
                      <Index each={view().dividers}>
                        {(d) => (
                          <div
                            role="separator"
                            aria-orientation={d().dir === "row" ? "vertical" : "horizontal"}
                            title="Drag to resize. Double-click for equal sizes."
                            class={cls(
                              "group/div absolute z-10 flex justify-center",
                              d().dir === "row" ? "w-[7px] -translate-x-1/2 cursor-col-resize" : "h-[7px] -translate-y-1/2 cursor-row-resize flex-col",
                            )}
                            style={
                              d().dir === "row"
                                ? { left: pct(d().group.x + d().at * d().group.w), top: pct(d().group.y), height: pct(d().group.h) }
                                : { top: pct(d().group.y + d().at * d().group.h), left: pct(d().group.x), width: pct(d().group.w) }
                            }
                            onPointerDown={(e) => startResize(e, d())}
                            onDblClick={() => evenSizes(d())}
                          >
                            <div class={cls("bg-line transition-colors group-hover/div:bg-accent/60", d().dir === "row" ? "h-full w-px" : "h-px w-full", resizing() && "bg-accent/60")} />
                          </div>
                        )}
                      </Index>
                      {dropZone()}
                    </div>
                  </div>
                )}
              </Show>
            </main>
            <Show when={carry()}>
              {(c) => (
                <div
                  class="pointer-events-none fixed z-50 flex max-w-56 items-center gap-1.5 rounded-lg border border-line-strong bg-raised px-2 py-1 text-sm text-fg shadow-float"
                  style={{ left: `${c().x + 14}px`, top: `${c().y + 14}px` }}
                >
                  <Columns size={12} class="shrink-0 text-accent" />
                  <span class="truncate">{titleOf(c().id)}</span>
                </div>
              )}
            </Show>
            <Show
              when={showPanel() && atLeastLg()}
              fallback={
                <div class="hidden lg:flex">
                  <Edge side="right" label={focus() ? "Leave focus mode (Z)" : "Show the side panel (\\)"} onClick={togglePanel} />
                </div>
              }
            >
              <div class="hidden lg:block">
                <SidePanel ws={w()} />
              </div>
            </Show>
          </div>
        </div>
      )}
    </Show>
  );
}
