import { For, Match, Show, Switch, batch, createEffect, createMemo, createSignal, lazy, onCleanup, onMount, untrack } from "solid-js";
import { Dynamic } from "solid-js/web";
import { getJSON, type Agent, type Branches, type Commit, type GitFile, type Win, type Workspace } from "../api";
import { act, agentLabel, ask, backTo, closeAllWindows, closeWindow as closeWin, closeWorkspace as closeWs, draft, forgetLastWindow, go, hasAgent, isBusy, modalOpen, lastWindow, moveWindow, noAgent, openDiff, closeDiff, pinDiff, diffId, diffLabel, diffTabs, goWhenShown, isDiff, setModes, startBranch, state, store, tilde, toast, viewOf } from "../store";
import { pipelineTone } from "../gitlab";
import { atLeastLg, cls, layoutChar, modelName, tokens } from "../util";
import { DiffPane } from "./ChangesReview";
import { OpenWorkspace } from "./OpenWorkspace";
import { FilePane, FileTree, setFindFile, type Mark } from "./FileView";
import { Commits, amendFor, setAmendFor } from "./Commits";
import { Conversation } from "./Conversation";
import { AgentHistory, SessionPane, showAgentHistory } from "./AgentHistory";
import { ArrowDown, ArrowUp, Bot, Check, Hand, Done, History, More, Branch, Chat, External, File, diffIcon, Layers, Maximize, Minimize, Minus, PanelRight, Pipeline, Plus, Refresh, Rename, Terminal as TermIcon, Trash, Undo, X } from "./icons";
import { Badge, Button, Edge, Empty, IconButton, MenuButton, Spinner, StatusPill, WindowIcon, kindIcon, SectionTitle, Resizer } from "./ui";
import { focus, movePanelTab, panelTab, panelTabs, panelWidth, setPanelTab, showNav, type PanelTab, showPanel, toggleFocus, togglePanel } from "../layout";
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

const PANEL_TAB = { git: ["Git", Branch], files: ["Files", File], agents: ["Agents", History] } as const satisfies Record<PanelTab, unknown>;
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
  return (
    <aside class="relative flex h-full shrink-0 flex-col border-l border-line bg-panel" style={{ width: `${panelWidth.width()}px` }}>
      <Resizer size={panelWidth} side="left" label="Side panel width" />
      <div class="flex shrink-0 gap-1 border-b border-line px-3 py-1.5" role="tablist">
        <For each={panelTabs()}>
          {(tab) => (
            <button
              role="tab"
              aria-selected={panelTab() === tab}
              draggable="true"
              title="Drag to reorder"
              class={cls(
                "flex items-center gap-1.5 rounded-md px-2 py-1 text-sm",
                panelTab() === tab ? "bg-hover text-fg" : "text-fg-3 hover:text-fg",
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
        <Show when={panelTab() === "files"}>
          <FileTree ws={p.ws} marks={marks()} />
        </Show>
        <Show when={panelTab() === "agents"}>
          <AgentHistory ws={p.ws} />
        </Show>
        <Show when={panelTab() === "git"}>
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
                <button class="ml-auto text-sm text-fg-2 hover:text-fg" onClick={() => openDiff({ workspace: p.ws.name, path: p.ws.path, file: null, title: `All changes in ${p.ws.name}` })}>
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
            <Commits ws={p.ws} />
          </Show>
        </Show>
      </div>
    </aside>
  );
}

export function WorkspaceView(p: { name: string; window: string | null }) {
  const ws = createMemo(() => state.workspaces.find((w) => w.name === p.name));
  const current = createMemo(() => ws()?.windows.find((w) => w.id === p.window) ?? null);
  const diffs = () => diffTabs()[p.name] ?? [];
  const diff = createMemo(() => diffs().find((d) => diffId(d) === p.window));
  const onDiff = () => !!diff();
  // The diff tab hides the window shown before it, so a terminal stays connected and keeps its screen.
  const shownId = createMemo<string | null>((prev) => current()?.id ?? (onDiff() ? prev : null), null);
  const shown = createMemo(() => ws()?.windows.find((w) => w.id === shownId()) ?? null);
  const agentOf = (w: Win | null) => (w?.agent ? store.agentsByKey().get(w.agent) : undefined);

  let tabs: HTMLDivElement | undefined;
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
  const [dx, setDx] = createSignal(0);
  const [settling, setSettling] = createSignal(false);
  let press: { id: string; x: number; pointer: number; touch: boolean; timer?: number } | null = null;
  let dragged = false;
  // Pointer moves only store the position; one frame loop scrolls the row and moves the tab.
  let pointerX = 0;
  let frame = 0;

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
    if (!d) return 0;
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
    frame = requestAnimationFrame(tick);
  };
  const EDGE = 48;
  const tick = () => {
    if (!drag() || settling() || !tabs) return;
    const r = tabs.getBoundingClientRect();
    // Faster the closer the pointer is to the edge, up to 16px a frame.
    const into = (d: number) => 16 * Math.min(1, Math.max(0, (EDGE - d) / EDGE));
    tabs.scrollLeft += into(r.right - pointerX) - into(pointerX - r.left);
    follow(pointerX);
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
        if (t !== d.from) moveWindow(p.name, d.id, before);
        endPress();
      });
    }, 160);
  };
  const onDragMove = (e: PointerEvent) => {
    if (!press || e.pointerId !== press.pointer || settling()) return;
    pointerX = e.clientX;
    if (!drag()) {
      const moved = Math.abs(e.clientX - press.x);
      if (press.touch && moved > 8) endPress();
      else if (!press.touch && moved > 5) begin();
    }
  };
  const onDragUp = (e: PointerEvent) => {
    if (!press || e.pointerId !== press.pointer) return;
    if (drag()) drop(true);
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
  const seen = new Set<string>();
  createEffect(() => {
    const w = ws();
    const c = current();
    if (c) seen.add(c.id);
    if (!w || c || onDiff()) return;
    const pickOne = () => {
      const back = backTo(w.name, p.window);
      if (back) return go({ view: "workspace", name: w.name, window: back }, true);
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

  const mode = () => {
    const w = shown();
    if (!w || w.kind !== "agent") return "terminal";
    return viewOf(w.id);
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

  const closeWindow = (win: Win) => {
    const w = ws();
    if (w) closeWin(w, win);
  };

  // With the tree only, the sidebar lists the windows. Without the sidebar (hidden, or a phone) the tabs come back.
  const tabsHidden = () => tabsMode() === "tree" && showNav();
  const newWindowMenu = (cls_: string) => (
    <MenuButton
      label="New window (c, t)"
      icon={<Show when={isBusy("new:agent") || isBusy("new:shell")} fallback={<Plus size={15} />}><Spinner size={13} /></Show>}
      size="sm"
      class={cls_}
      items={[
        ...(hasAgent() ? [{ label: "Agent", icon: <Bot size={14} />, hint: "c", run: () => open("agent") }] : []),
        { label: "Terminal", icon: <TermIcon size={14} />, hint: "t", run: () => open("shell") },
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
    const wins = ws()?.windows ?? [];
    const i = wins.findIndex((w) => w.id === p.window);
    const alt = e.altKey && !char;
    const k = alt ? e.code.replace(/^Digit/, "") : e.key;
    if (alt && e.shiftKey && (k === "ArrowLeft" || k === "ArrowRight")) {
      const j = k === "ArrowLeft" ? i - 1 : i + 1;
      if (i >= 0 && j >= 0 && j < wins.length) moveWindow(p.name, wins[i].id, k === "ArrowLeft" ? wins[j].id : (wins[j + 1]?.id ?? null));
    } else if (alt && /^[1-9]$/.test(k)) {
      const w = wins[+k - 1];
      if (w) go({ view: "workspace", name: p.name, window: w.id });
    } else if (alt) return;
    else if (k === "]" && wins.length) go({ view: "workspace", name: p.name, window: wins[(i + 1) % wins.length].id });
    else if (k === "[" && wins.length) go({ view: "workspace", name: p.name, window: wins[((i < 0 ? wins.length : i) - 1 + wins.length) % wins.length].id });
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

          <nav class={cls("flex items-center gap-1.5 border-b border-line bg-panel/60 px-2 py-0.5 sm:px-3", tabsHidden() && "md:hidden")}>
            <div
              ref={tabs}
              class="flex min-w-0 items-center gap-1.5 overflow-x-auto overflow-y-hidden py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              // Like Chrome: tabs share one width, which only shrinks when the row is full.
              style={{ flex: `0 1 calc(${w().windows.length + diffs().length} * 13.375rem - 0.375rem)` }}
              role="tablist"
              onWheel={wheelTabs}
            >
              <For each={w().windows}>
                {(win, i) => {
                  const a = () => agentOf(win);
                  const active = () => win.id === p.window;
                  const lifted = () => drag()?.id === win.id;
                  return (
                    <div
                      role="tab"
                      aria-selected={active()}
                      data-win={win.id}
                      class={cls(
                        "group relative flex h-8 min-w-28 max-w-52 flex-[1_1_0%] cursor-pointer select-none items-center gap-2 rounded-lg border pl-2.5 pr-1.5 text-base",
                        active() || lifted()
                          ? cls("border-line-strong bg-raised text-fg", lifted() ? "z-10 cursor-grabbing shadow-lg" : "shadow-soft")
                          : "border-line bg-raised/40 text-fg-2 hover:border-line-strong hover:bg-raised/80 hover:text-fg",
                        !drag() ? "transition-colors" : cls("will-change-transform", !lifted() && "transition-transform duration-150 ease-out"),
                        lifted() && settling() && "transition-transform duration-150 ease-out",
                      )}
                      style={{ transform: drag() ? `translateX(${shiftOf(win.id)}px)` : undefined }}
                      onPointerDown={(e) => onTabDown(e, win.id)}
                      onContextMenu={(e) => drag() && e.preventDefault()}
                      onClick={() => dragged || go({ view: "workspace", name: p.name, window: win.id })}
                      onAuxClick={(e) => e.button === 1 && closeWindow(win)}
                      title={`${win.command} · Alt+${i() + 1}`}
                    >
                      <WindowIcon status={a()?.status} icon={kindIcon(win)} size={14} active={active()} />
                      <span class="min-w-0 flex-1 truncate">{a()?.title ?? win.running ?? win.name}</span>
                      <Show when={diffs().find((d) => diffId(d) === backTo(p.name, win.id))}>
                        {(d) => (
                          <button
                            class="flex h-5 min-w-0 max-w-[6rem] items-center gap-1 rounded bg-hover px-1.5 text-xs text-fg-3 hover:bg-accent/15 hover:text-accent"
                            title={`Opened from ${diffLabel(d())}: go back to it. Closing this window goes back too.`}
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation();
                              go({ view: "workspace", name: p.name, window: diffId(d()) });
                            }}
                          >
                            <Undo size={11} class="shrink-0" />
                            <span class="truncate">{diffLabel(d())}</span>
                          </button>
                        )}
                      </Show>
                      <button
                        class={cls(
                          "grid size-5 shrink-0 place-items-center rounded text-fg-3 hover:bg-hover hover:text-fg group-hover:opacity-100",
                          active() ? "opacity-60" : "opacity-0",
                        )}
                        onClick={(e) => {
                          e.stopPropagation();
                          closeWindow(win);
                        }}
                        aria-label="Close window"
                      >
                        <X size={12} />
                      </button>
                      <Show when={active()}>
                        <span class="absolute inset-x-3 -bottom-px h-[2px] rounded-full bg-accent" />
                      </Show>
                    </div>
                  );
                }}
              </For>
              <For each={diffs()}>
                {(d) => {
                  const id = diffId(d);
                  const active = () => p.window === id;
                  return (
                    <div
                      role="tab"
                      aria-selected={active()}
                      class={cls(
                        "group relative flex h-8 min-w-28 max-w-52 flex-[1_1_0%] cursor-pointer select-none items-center gap-2 rounded-lg border border-dashed pl-2.5 pr-1.5 text-base transition-colors",
                        active() ? "border-line-strong bg-raised text-fg shadow-soft" : "border-line bg-raised/40 text-fg-2 hover:border-line-strong hover:bg-raised/80 hover:text-fg",
                      )}
                      onClick={() => go({ view: "workspace", name: p.name, window: id })}
                      onDblClick={() => pinDiff(p.name, id)}
                      onAuxClick={(e) => e.button === 1 && closeDiff(p.name, id)}
                      title={d.commit ? `${d.commit.short} ${d.commit.title}` : d.title}
                    >
                      <Dynamic component={diffIcon(d)} size={14} class={active() ? "text-accent" : "text-fg-3"} />
                      <span class={cls("min-w-0 flex-1 truncate", d.preview && "italic")}>{diffLabel(d)}</span>
                      <button
                        class={cls(
                          "grid size-5 shrink-0 place-items-center rounded text-fg-3 hover:bg-hover hover:text-fg group-hover:opacity-100",
                          active() ? "opacity-60" : "opacity-0",
                        )}
                        onClick={(e) => {
                          e.stopPropagation();
                          closeDiff(p.name, id);
                        }}
                        aria-label="Close diff"
                      >
                        <X size={12} />
                      </button>
                      <Show when={active()}>
                        <span class="absolute inset-x-3 -bottom-px h-[2px] rounded-full bg-accent" />
                      </Show>
                    </div>
                  );
                }}
              </For>
            </div>
            {newWindowMenu("ml-0.5 shrink-0")}
          </nav>

          <div class="flex min-h-0 flex-1">
            <main class="flex min-w-0 flex-1 flex-col">
              <Show when={diff()} keyed>
                {(d) => (
                  <div
                    class="min-h-0 flex-1"
                    onKeyDown={(e) => {
                      if (e.key !== "Escape" || e.defaultPrevented || (e.target as HTMLElement).closest("input,textarea")) return;
                      e.preventDefault();
                      go({ view: "workspace", name: p.name, window: lastWindow(p.name) ?? null });
                    }}
                  >
                    <Switch fallback={<DiffPane target={d} onClose={() => closeDiff(p.name, diffId(d))} />}>
                      <Match when={d.kind === "file"}>
                        <FilePane target={d} changed={!!ws()?.git?.files.some((f) => f.path === d.file)} onClose={() => closeDiff(p.name, diffId(d))} />
                      </Match>
                      <Match when={d.kind === "session"}>
                        <SessionPane target={d} onClose={() => closeDiff(p.name, diffId(d))} />
                      </Match>
                    </Switch>
                  </div>
                )}
              </Show>
              <Show
                when={shown()}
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
                {(win) => (
                  <div class={cls("flex min-h-0 flex-1 flex-col", onDiff() && "hidden")}>
                    <Show when={mode() !== "chat" && agentOf(win())?.needs_permission && agentOf(win())}>
                      {(a) => <PermissionBar agent={a()} />}
                    </Show>
                    <div class="min-h-0 flex-1">
                      <Show
                        when={mode() === "chat" && agentOf(win())}
                        fallback={
                          // A Claude shows in state once its SessionStart hook reports; until then its chat has nothing to show.
                          <Show when={mode() === "chat" && state.agent.claude} fallback={<Terminal window={win().id} focus={!onDiff()} />}>
                            <div class="grid h-full place-items-center">
                              <div class="flex flex-col items-center gap-3 text-sm text-fg-3">
                                <Spinner size={18} />
                                <span>Starting {agentLabel()}…</span>
                                <Button size="sm" variant="secondary" onClick={() => setMode("terminal")}>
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
                )}
              </Show>
            </main>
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
