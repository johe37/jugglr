import { For, Show, createEffect, createMemo, createResource, createSignal, on, type JSX } from "solid-js";
import { getJSON } from "../api";
import {
  act,
  agentRoute,
  configTheme,
  enableNotifications,
  go,
  agentLabel,
  hasAgent,
  newChat,
  paletteMode,
  paletteOpen,
  route,
  openDir,
  openPalette,
  pickTheme,
  reopen,
  setComposer,
  setHelpOpen,
  setSettingsOpen,
  setPaletteOpen,
  setThemePreview,
  state,
  themeChoice,
} from "../store";
import { saveScope } from "../settings";
import { CHOICES, choiceLabel } from "../themes";
import { allMrs } from "../gitlab";
import { STATUS, alive, basename, cls, fuzzy, fuzzyWords, keyText } from "../util";
import { Bell, Bot, Chart, Cog, Chat, Columns, Undo, Folder, Git, History, Keyboard, Layers, Maximize, PanelLeft, PanelRight, Refresh, Search, Juggle, Sun, Terminal } from "./icons";
import { showAgentHistory } from "./AgentHistory";
import { Kbd, StatusDot, SectionTitle } from "./ui";
import { focus, paneCommands, showList, showNav, showPanel, toggleFocus, toggleList, toggleNav, togglePanel } from "../layout";

interface Item {
  id: string;
  group: string;
  title: string;
  hint?: string;
  /** Its shortcut, shown as keys. */
  keys?: string;
  icon: JSX.Element;
  keywords?: string;
  /** The theme to show while this item is under the cursor. */
  preview?: string;
  run: (mod: boolean) => void;
}

type Dirs = { dirs: [string, boolean][]; recent: string[]; home: string };

export const [dirsVersion, setDirsVersion] = createSignal(0);

function short(p: string, home: string) {
  return p.startsWith(home) ? "~" + p.slice(home.length) : p;
}

/** The text with the characters the query matched in bold. */
function Marked(p: { text: string; query: string }) {
  const runs = createMemo(() => {
    const hits = new Set<number>();
    for (const w of p.query.trim().split(/\s+/).filter(Boolean)) fuzzy(w, p.text)?.hits.forEach((i) => hits.add(i));
    // A lone letter in the middle of a word is noise; runs and word starts are what you typed.
    const start = (i: number) => i === 0 || " /-_.".includes(p.text[i - 1]);
    for (const i of [...hits]) if (!hits.has(i - 1) && !hits.has(i + 1) && !start(i)) hits.delete(i);
    const out: { text: string; hit: boolean }[] = [];
    for (let i = 0; i < p.text.length; i++) {
      const hit = hits.has(i);
      const last = out[out.length - 1];
      if (last && last.hit === hit) last.text += p.text[i];
      else out.push({ text: p.text[i], hit });
    }
    return out;
  });
  return <For each={runs()}>{(r) => (r.hit ? <span class="font-semibold text-accent">{r.text}</span> : r.text)}</For>;
}

export function Palette() {
  const [query, setQuery] = createSignal("");
  const [sel, setSel] = createSignal(0);
  let input!: HTMLInputElement;
  let list!: HTMLDivElement;
  const [dirs] = createResource(
    () => (paletteOpen() ? dirsVersion() + 1 : false),
    () => getJSON<Dirs>("/api/dirs").catch(() => null),
  );

  createEffect(
    on(paletteOpen, (o) => {
      if (o) {
        setQuery("");
        setSel(paletteMode() === "theme" ? currentTheme() : 0);
        queueMicrotask(() => input?.focus());
      }
    }),
  );
  createEffect(on(query, () => setSel(0)));

  const close = () => setPaletteOpen(false);
  const currentTheme = () => {
    const c = themeChoice();
    return c === null ? 0 : CHOICES.indexOf(c) + 1;
  };
  const here = () => {
    const r = route();
    return r.view === "workspace" ? state.workspaces.find((w) => w.name === r.name) : undefined;
  };

  const dirItems = createMemo<Item[]>(() => {
    const d = dirs.latest;
    if (!d) return [];
    const seen = new Set<string>();
    const ordered = [...d.recent.map((p) => [p, true] as [string, boolean]), ...d.dirs].filter(([p]) => !seen.has(p) && (seen.add(p), true));
    return ordered.map(([p, repo]) => ({
      id: `dir:${p}`,
      group: "Open a workspace",
      title: basename(p),
      hint: short(p, d.home),
      keywords: p,
      icon: repo ? <Git size={15} /> : <Folder size={15} />,
      run: (mod) => {
        close();
        if (mod) return setComposer({ path: p });
        void openDir(p);
      },
    }));
  });

  const themeItems = (): Item[] => [
    ...(themeChoice() === null
      ? []
      : [
          {
            id: "theme:config",
            group: "Theme",
            title: `Use the config theme (${choiceLabel(configTheme())})`,
            hint: "Drop this browser's theme",
            icon: <Sun size={15} />,
            preview: configTheme(),
            run: () => (close(), pickTheme(null)),
          },
        ]),
    ...CHOICES.map((c) => ({
      id: `theme:${c}`,
      group: "Theme",
      title: choiceLabel(c),
      hint: (themeChoice() ?? configTheme()) === c ? "Current" : saveScope() === "all" ? "For every browser" : "This browser only",
      icon: <Sun size={15} />,
      preview: c,
      run: () => (close(), pickTheme(c)),
    })),
  ];

  const items = createMemo<Item[]>(() => {
    if (!paletteOpen()) return [];
    if (paletteMode() === "open") return dirItems();
    if (paletteMode() === "theme") return themeItems();
    const ws = here();
    const commands: Item[] = [
      ...(hasAgent()
        ? [
            { id: "new-agent", group: "Actions", title: "New agent…", hint: `Start ${agentLabel()} with a task`, icon: <Juggle size={15} />, keywords: "claude start task prompt", run: () => (close(), setComposer({ path: ws?.path ?? null })) },
            { id: "new-chat", group: "Actions", title: "New chat…", hint: `${agentLabel()} outside any repo`, icon: <Chat size={15} />, keywords: "claude question ask", run: () => (close(), newChat()) },
          ]
        : []),
      ...(ws
        ? [
            { id: "new-term", group: "Actions", title: `New terminal in ${ws.name}`, icon: <Terminal size={15} />, keywords: "shell", run: () => (close(), act({ type: "new_window", workspace: ws.name, kind: "shell" }, { quiet: true }).then((r) => r.ok && r.window && go({ view: "workspace", name: ws.name, window: r.window }))) },
          ]
        : []),
      { id: "go-agents", group: "Go to", title: "Agents", icon: <Bot size={15} />, run: () => (close(), go({ view: "agents" })) },
      { id: "go-insights", group: "Go to", title: "Insights", icon: <Chart size={15} />, keywords: "tokens usage cost limits metrics activity", run: () => (close(), go({ view: "insights" })) },
      ...(state.gitlab.enabled ? [{ id: "go-gitlab", group: "Go to", title: "GitLab", icon: <Git size={15} />, run: () => (close(), go({ view: "gitlab", key: null })) }] : []),
      ...state.workspaces.map((w) => ({
        id: `ws:${w.name}`,
        group: "Workspaces",
        title: w.name,
        hint: w.git?.branch ?? w.short_path,
        keywords: w.path,
        icon: <Layers size={15} />,
        run: () => (close(), go({ view: "workspace", name: w.name, window: null })),
      })),
      ...state.agents
        .filter((a) => alive(a.status))
        .sort((a, b) => STATUS[a.status].rank - STATUS[b.status].rank)
        .map((a) => ({
          id: `agent:${a.key}`,
          group: "Agents",
          title: a.title,
          hint: `${a.name} · ${STATUS[a.status].label}`,
          keywords: `${a.name} ${a.branch ?? ""}`,
          icon: <StatusDot status={a.status} />,
          run: () => (close(), go(agentRoute(a))),
        })),
      ...allMrs().map((m) => ({
        id: `mr:${m.key}`,
        group: "GitLab",
        title: `!${m.iid} ${m.title}`,
        hint: m.project.split("/").pop(),
        keywords: `${m.project} ${m.branch} ${m.author}`,
        icon: <Git size={15} />,
        run: () => (close(), go({ view: "gitlab", key: m.key })),
      })),
      ...state.gitlab.issues.map((i) => ({
        id: `issue:${i.key}`,
        group: "GitLab",
        title: `#${i.iid} ${i.title}`,
        hint: i.project.split("/").pop(),
        keywords: `${i.project} ${i.labels.join(" ")}`,
        icon: <Git size={15} />,
        run: () => (close(), go({ view: "gitlab", key: i.key })),
      })),
      ...(route().view === "workspace" ? [{ id: "earlier", group: "Layout", title: "Agents", hint: "In the side panel", icon: <History size={15} />, keywords: "history past closed sessions resume fork", run: () => (close(), showAgentHistory()) }] : []),
      ...state.closed.map((c) => ({
        id: `closed:${c.id}`,
        group: "Closed",
        title: `Reopen ${c.name}`,
        hint: c.short_path,
        keywords: c.path,
        icon: <Undo size={15} />,
        run: () => (close(), void reopen(c.id)),
      })),
      { id: "theme", group: "Settings", title: "Change theme…", hint: choiceLabel(themeChoice() ?? configTheme()), icon: <Sun size={15} />, keywords: "color dark light", run: () => (setQuery(""), openPalette("theme"), setSel(currentTheme())) },
      { id: "notify", group: "Settings", title: "Turn on notifications", icon: <Bell size={15} />, run: () => (close(), enableNotifications()) },
      { id: "rescan", group: "Settings", title: "Scan for new repos", hint: "After you clone one", icon: <Refresh size={15} />, run: () => (close(), act({ type: "rescan" }).then(() => setTimeout(() => setDirsVersion((v) => v + 1), 1500))) },
      { id: "focus", group: "Layout", title: focus() ? "Leave focus mode" : "Focus mode", keys: "z", icon: <Maximize size={15} />, keywords: "fullscreen zen hide", run: () => (close(), toggleFocus()) },
      { id: "nav", group: "Layout", title: showNav() ? "Collapse the sidebar" : "Expand the sidebar", keys: "|", icon: <PanelLeft size={15} />, keywords: "navigation collapse", run: () => (close(), toggleNav()) },
      ...Object.entries(paneCommands() ?? {})
        .filter(([k]) => k.length === 1)
        .map(([key, c]) => ({ id: `pane:${key}`, group: "Split", title: c.label, keys: `Ctrl . ${c.keys}`, icon: <Columns size={15} />, keywords: "split pane focus", run: () => (close(), c.run()) })),
      ...(route().view === "workspace" ? [{ id: "panel", group: "Layout", title: showPanel() ? "Hide the side panel" : "Show the side panel", keys: "\\", icon: <PanelRight size={15} />, keywords: "right git", run: () => (close(), togglePanel()) }] : []),
      ...(route().view === "gitlab" ? [{ id: "list", group: "Layout", title: showList() ? "Hide the list" : "Show the list", keys: "b", icon: <PanelLeft size={15} />, keywords: "merge requests collapse", run: () => (close(), toggleList()) }] : []),
      { id: "settings", group: "Settings", title: "Settings…", keys: ",", icon: <Cog size={15} />, keywords: "preferences options", run: () => (close(), setSettingsOpen(true)) },
      { id: "help", group: "Settings", title: "Keyboard shortcuts", icon: <Keyboard size={15} />, run: () => (close(), setHelpOpen(true)) },
    ];
    return commands;
  });

  const results = createMemo(() => {
    const q = query().trim();
    let out: Item[];
    if (!q) out = items().slice(0, 60);
    else {
      // Directories only join the list when you search: then you can open any repo from here.
      const all = paletteMode() === "open" || paletteMode() === "theme" ? items() : [...items(), ...dirItems()];
      const scored: [number, Item][] = [];
      for (const it of all) {
        const s = fuzzyWords(q, `${it.title} ${it.keywords ?? ""}`);
        if (s !== null) scored.push([s + (it.group === "Open a workspace" ? -2 : 0), it]);
      }
      // Groups stay together, the group with the best match first.
      const best = new Map<string, number>();
      for (const [sc, it] of scored) best.set(it.group, Math.max(best.get(it.group) ?? -Infinity, sc));
      scored.sort((a, b) => best.get(b[1].group)! - best.get(a[1].group)! || a[1].group.localeCompare(b[1].group) || b[0] - a[0]);
      out = scored.slice(0, 60).map(([, it]) => it);
    }
    // A typed path opens as it is, even when the scan does not know it.
    if (/^[~/.]/.test(q) && paletteMode() !== "theme") {
      out.unshift({
        id: "path",
        group: "Open a workspace",
        title: `Open ${q}`,
        hint: `${keyText("Mod Enter")} starts an agent there`,
        icon: <Folder size={15} />,
        run: (mod) => {
          close();
          if (mod) return setComposer({ path: q });
          void openDir(q);
        },
      });
    }
    return out;
  });

  createEffect(() => setThemePreview(paletteOpen() ? (results()[sel()]?.preview ?? null) : null));

  createEffect(() => {
    const el = list?.querySelector(`[data-index="${sel()}"]`) as HTMLElement | null;
    el?.scrollIntoView({ block: "nearest" });
  });

  const onKey = (e: KeyboardEvent) => {
    const n = results().length;
    if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) {
      e.preventDefault();
      setSel((s) => (s + 1) % Math.max(n, 1));
    } else if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) {
      e.preventDefault();
      setSel((s) => (s - 1 + n) % Math.max(n, 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      results()[sel()]?.run(e.ctrlKey || e.metaKey);
    } else if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
    e.stopPropagation();
  };

  return (
    <Show when={paletteOpen()}>
      <div class="fixed inset-0 z-50 flex items-start justify-center bg-black/30 px-4 pt-[12vh] backdrop-blur-[2px] animate-fade-in" onMouseDown={(e) => e.target === e.currentTarget && close()}>
        <div class="flex h-[min(70vh,34rem)] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-line-strong bg-raised shadow-float animate-pop-in" role="dialog" aria-label="Command palette">
          <div class="flex items-center gap-3 border-b border-line px-4">
            <Search size={16} class="text-fg-3" />
            <input
              ref={input}
              value={query()}
              onInput={(e) => setQuery(e.currentTarget.value)}
              onKeyDown={onKey}
              placeholder={paletteMode() === "open" ? "Search repos and folders, or type a path…" : paletteMode() === "theme" ? "Pick a theme…" : "Search workspaces, agents and actions…"}
              class="h-12 min-w-0 flex-1 bg-transparent text-lg text-fg outline-none placeholder:text-fg-3"
              spellcheck={false}
              autocomplete="off"
            />
            <Kbd>esc</Kbd>
          </div>
          <div ref={list} class="min-h-0 flex-1 overflow-y-auto p-1.5">
            <Show when={results().length} fallback={<div class="px-3 py-10 text-center text-fg-3">{dirs.loading && paletteMode() === "open" ? "Loading folders…" : "No matches"}</div>}>
              <For each={results()}>
                {(it, i) => (
                  <>
                    <Show when={i() === 0 || results()[i() - 1].group !== it.group}>
                      <SectionTitle as="div" class="px-3 pb-1 pt-2.5">{it.group}</SectionTitle>
                    </Show>
                    <button
                      data-index={i()}
                      class={cls("flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left", sel() === i() ? "bg-hover text-fg" : "text-fg-2")}
                      onMouseMove={() => setSel(i())}
                      onClick={(e) => it.run(e.ctrlKey || e.metaKey)}
                    >
                      <span class="grid w-4 shrink-0 place-items-center text-fg-3">{it.icon}</span>
                      <span class="truncate text-base text-fg"><Marked text={it.title} query={query()} /></span>
                      <Show when={it.hint}>
                        <span class="ml-auto shrink-0 truncate pl-3 text-sm text-fg-3">{it.hint}</span>
                      </Show>
                      <Show when={it.keys}>
                        <Kbd class="ml-auto shrink-0 pl-3">{it.keys!}</Kbd>
                      </Show>
                    </button>
                  </>
                )}
              </For>
            </Show>
          </div>
          <div class="flex items-center gap-4 border-t border-line px-4 py-2 text-xs text-fg-3">
            <span class="flex items-center gap-1"><Kbd>↑ ↓</Kbd> move</span>
            <span class="flex items-center gap-1"><Kbd>Enter</Kbd> open</span>
            <span class="flex items-center gap-1"><Kbd>Mod Enter</Kbd> agent in folder</span>
            <span class="ml-auto flex items-center gap-1"><Kbd>Ctrl .</Kbd> shortcuts</span>
          </div>
        </div>
      </div>
    </Show>
  );
}
