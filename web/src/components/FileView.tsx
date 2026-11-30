import { For, Show, createEffect, createMemo, createResource, createSignal, on } from "solid-js";
import { getJSON, type Workspace } from "../api";
import { highlightLines, language } from "../highlight";
import { act, agentLabel, diffId, editorsOf, go, openDiff, returnTo, route, type DiffTarget } from "../store";
import { cls, fuzzyWords } from "../util";
import { ask, askable, canStart, edit } from "./ChangesReview";
import type { DiffLine } from "./Diff";
import { ChevronDown, Code, Eye, File, FileDiff, Folder, Plus, Refresh, Search, Juggle, X } from "./icons";
import { linesLabel } from "./MrReview";
import { ReviewDiff } from "./ReviewDiff";
import { Button, IconButton, MenuButton, Spinner } from "./ui";

type Listing = { files: string[]; more: boolean; git: boolean };
type Content = { size: number; text?: string; binary?: boolean; too_large?: boolean };
/** A change marker for a path: the letter and its color. */
export type Mark = { letter: string; tone: string; title: string };

/** Bumped by the f key: the file tree takes focus. */
export const [findFile, setFindFile] = createSignal(0);

export const fileTarget = (ws: Workspace, file: string): DiffTarget => ({ workspace: ws.name, path: ws.path, file, title: file, kind: "file" });

/** Open file in $EDITOR, or go to the editor already open on it. Closing the editor goes back to the file's tab, if open. */
function editFile(ws: Workspace, file: string) {
  const from = diffId(fileTarget(ws, file));
  const open = editorsOf(ws.name, from, file)[0];
  if (open) return go({ view: "workspace", name: ws.name, window: open.id });
  void act({ type: "open_file", workspace: ws.name, file }, { key: `edit:${file}` }).then((r) => {
    if (!r.ok || !r.window) return;
    returnTo(r.window, from, file);
    go({ view: "workspace", name: ws.name, window: r.window });
  });
}

type Dir = { name: string; path: string; dirs: Dir[]; files: string[] };

function buildTree(files: string[]): Dir {
  const root: Dir = { name: "", path: "", dirs: [], files: [] };
  const index = new Map<string, Dir>([["", root]]);
  const dirOf = (path: string): Dir => {
    const known = index.get(path);
    if (known) return known;
    const cut = path.lastIndexOf("/");
    const parent = dirOf(cut < 0 ? "" : path.slice(0, cut));
    const d: Dir = { name: path.slice(cut + 1), path, dirs: [], files: [] };
    parent.dirs.push(d);
    index.set(path, d);
    return d;
  };
  for (const f of files) {
    const cut = f.lastIndexOf("/");
    dirOf(cut < 0 ? "" : f.slice(0, cut)).files.push(f);
  }
  const sort = (d: Dir) => {
    d.dirs.sort((a, b) => a.name.localeCompare(b.name));
    d.files.sort((a, b) => a.localeCompare(b));
    d.dirs.forEach(sort);
  };
  sort(root);
  return root;
}

/** The open folders of each workspace, kept while the page lives. */
const [opened, setOpened] = createSignal<Record<string, string[]>>({});

const baseName = (f: string) => f.slice(f.lastIndexOf("/") + 1);

export function FileTree(p: { ws: Workspace; marks: Map<string, Mark> }) {
  // A new, removed or changed file changes the git status, and with it this key.
  const changes = createMemo(() => [...p.marks.keys()].join("\n"));
  const [list, { refetch }] = createResource(
    () => p.ws.path,
    (path) => getJSON<Listing>(`/api/files?path=${encodeURIComponent(path)}`),
  );
  createEffect(on(changes, () => refetch(), { defer: true }));
  const tree = createMemo(() => buildTree(list.latest?.files ?? []));
  const open = () => new Set(opened()[p.ws.name] ?? []);
  const toggle = (dir: string) =>
    setOpened((o) => {
      const s = new Set(o[p.ws.name] ?? []);
      if (!s.delete(dir)) s.add(dir);
      return { ...o, [p.ws.name]: [...s] };
    });
  const shown = () => {
    const r = route();
    return r.view === "workspace" && r.name === p.ws.name ? r.window : null;
  };
  // Git lists an untracked folder once, with a trailing slash; the files in it are new too.
  const markOf = (f: string): Mark | undefined => {
    const m = p.marks.get(f);
    if (m) return m;
    for (let i = f.lastIndexOf("/"); i > 0; i = f.lastIndexOf("/", i - 1)) {
      const d = p.marks.get(f.slice(0, i + 1));
      if (d) return d;
    }
  };
  const dirChanged = createMemo(() => {
    const s = new Set<string>();
    for (const f of p.marks.keys()) for (let i = f.indexOf("/"); i > 0; i = f.indexOf("/", i + 1)) s.add(f.slice(0, i));
    return s;
  });

  const [query, setQuery] = createSignal("");
  const [cursor, setCursor] = createSignal(0);
  const found = createMemo(() => {
    const q = query().trim();
    if (!q) return [];
    const hits: { f: string; s: number }[] = [];
    for (const f of list.latest?.files ?? []) {
      const s = fuzzyWords(q, f);
      if (s != null) hits.push({ f, s });
    }
    return hits.sort((a, b) => b.s - a.s).slice(0, 200).map((h) => h.f);
  });
  createEffect(on(query, () => setCursor(0)));
  let input!: HTMLInputElement;
  createEffect(on(findFile, () => queueMicrotask(() => (input.focus(), input.select())), { defer: true }));
  const read = (f: string, pin = false) => openDiff(fileTarget(p.ws, f), !pin);
  // Ctrl or Cmd reads the file instead.
  const pick = (f: string, e: MouseEvent | KeyboardEvent) => (e.ctrlKey || e.metaKey ? read(f, true) : editFile(p.ws, f));
  const onKey = (e: KeyboardEvent) => {
    const n = found().length;
    if (e.key === "ArrowDown" && n) setCursor((cursor() + 1) % n);
    else if (e.key === "ArrowUp" && n) setCursor((cursor() - 1 + n) % n);
    else if (e.key === "Enter" && n) {
      pick(found()[cursor()], e);
      setQuery("");
    } else if (e.key === "Escape") {
      if (query()) setQuery("");
      else input.blur();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const row = "group flex min-w-0 w-full cursor-pointer items-center gap-1.5 rounded-md py-0.5 pr-1.5 text-left text-sm hover:bg-hover";
  const FileRow = (q: { f: string; depth: number; dir?: boolean }) => {
    const m = () => markOf(q.f);
    const active = () => {
      const id = diffId(fileTarget(p.ws, q.f));
      const w = shown();
      return w === id || (!!w && editorsOf(p.ws.name, id, q.f).some((x) => x.id === w));
    };
    const cut = q.f.lastIndexOf("/");
    return (
      <div class="group/row relative">
        <button
          class={cls(row, "pr-7!", active() && "bg-accent-soft text-fg")}
          style={{ "padding-left": `${q.depth * 12 + 22}px` }}
          title={`${m() ? `${m()!.title}: ` : ""}${q.f}\nClick to edit, Ctrl-click to read`}
          onClick={(e) => pick(q.f, e)}
        >
          <span class={cls("min-w-0 flex-1 truncate font-mono", m() ? m()!.tone : "text-fg-2", active() && !m() && "text-fg")}>
            {baseName(q.f)}
            <Show when={q.dir && cut > 0}>
              <span class="ml-1.5 text-fg-3">{q.f.slice(0, cut)}</span>
            </Show>
          </span>
          <Show when={m()}>
            <span class={cls("w-3 shrink-0 text-center font-mono text-xs font-semibold", m()!.tone)}>{m()!.letter}</span>
          </Show>
        </button>
        <button
          class="absolute right-0.5 top-1/2 grid size-5 -translate-y-1/2 place-items-center rounded text-fg-3 opacity-0 hover:bg-raised hover:text-fg focus:opacity-100 group-hover/row:opacity-100 pointer-coarse:opacity-100"
          title="Read the file"
          aria-label={`Read ${q.f}`}
          onClick={() => read(q.f, true)}
        >
          <Eye size={13} />
        </button>
      </div>
    );
  };
  const DirRows = (q: { d: Dir; depth: number }) => (
    <>
      <For each={q.d.dirs}>
        {(d) => (
          <>
            <button class={row} style={{ "padding-left": `${q.depth * 12 + 4}px` }} onClick={() => toggle(d.path)} aria-expanded={open().has(d.path)} title={d.path}>
              <ChevronDown size={12} class={cls("shrink-0 text-fg-3 transition-transform", !open().has(d.path) && "-rotate-90")} />
              <Folder size={13} class="shrink-0 text-fg-3" />
              <span class={cls("min-w-0 flex-1 truncate font-mono", dirChanged().has(d.path) ? "text-fg" : "text-fg-2")}>{d.name}</span>
              <Show when={dirChanged().has(d.path)}>
                <span class="mr-1 size-1.5 shrink-0 rounded-full bg-working" title="Has changes" />
              </Show>
            </button>
            <Show when={open().has(d.path)}>
              <DirRows d={d} depth={q.depth + 1} />
            </Show>
          </>
        )}
      </For>
      <For each={q.d.files}>{(f) => <FileRow f={f} depth={q.depth} />}</For>
    </>
  );

  return (
    <section class="flex min-h-0 flex-col p-3">
      <div class="mb-2 flex items-center gap-1.5">
        <label class="flex min-w-0 flex-1 items-center gap-1.5 rounded-md border border-line-strong bg-raised px-2 focus-within:border-accent/60">
          <Search size={13} class="shrink-0 text-fg-3" />
          <input
            ref={input}
            value={query()}
            onInput={(e) => setQuery(e.currentTarget.value)}
            onKeyDown={onKey}
            placeholder="Find a file (f)"
            aria-label="Find a file"
            class="h-7 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-fg-3"
          />
          <Show when={query()}>
            <button class="text-fg-3 hover:text-fg" aria-label="Clear" onClick={() => setQuery("")}>
              <X size={12} />
            </button>
          </Show>
        </label>
        <button class="grid size-7 shrink-0 place-items-center rounded-md text-fg-3 hover:bg-hover hover:text-fg" title="Refresh files" aria-label="Refresh files" onClick={() => refetch()}>
          <Show when={list.loading} fallback={<Refresh size={13} />}>
            <Spinner size={12} />
          </Show>
        </button>
      </div>
      <Show when={!list.error} fallback={<div class="px-1 text-sm text-danger">{String(list.error)}</div>}>
        <Show when={list.latest} fallback={<div class="flex flex-col gap-1.5">{[0, 1, 2, 3, 4].map(() => <div class="skeleton h-5" />)}</div>}>
          <Show
            when={query().trim()}
            fallback={
              <Show when={list.latest!.files.length} fallback={<div class="px-1 text-sm text-fg-3">No files</div>}>
                <div class="flex flex-col">
                  <DirRows d={tree()} depth={0} />
                </div>
              </Show>
            }
          >
            <Show when={found().length} fallback={<div class="px-1 text-sm text-fg-3">No file matches</div>}>
              <div class="flex flex-col">
                <For each={found()}>
                  {(f, i) => (
                    <div class={cls("rounded-md", i() === cursor() && "bg-hover")} onMouseEnter={() => setCursor(i())}>
                      <FileRow f={f} depth={-1} dir />
                    </div>
                  )}
                </For>
              </div>
            </Show>
          </Show>
          <Show when={list.latest!.more}>
            <div class="mt-2 px-1 text-xs text-fg-3">Shows the first {list.latest!.files.length} files.</div>
          </Show>
        </Show>
      </Show>
    </section>
  );
}

const HIGHLIGHT_MAX = 3000;

/** Where each file tab was scrolled to. */
const scrolls = new Map<string, number>();

/** A file of the checkout, to read and ask Claude about. It fills a workspace's file tab. */
export function FilePane(p: { target: DiffTarget; changed: boolean; onClose: () => void }) {
  const file = () => p.target.file!;
  const [content, { refetch }] = createResource(
    () => p.target,
    (d) => getJSON<Content>(`/api/file?path=${encodeURIComponent(d.path)}&file=${encodeURIComponent(d.file!)}`),
  );
  const lines = createMemo<DiffLine[]>(() => {
    const text = content.latest?.text;
    if (text == null) return [];
    const all = text.replace(/\n$/, "").split("\n");
    return all.map((t, i) => ({ type: "ctx", text: t, old: i + 1, new: i + 1 }));
  });
  const html = createMemo(() => {
    const lang = language(file());
    const text = content.latest?.text;
    if (!lang || text == null) return undefined;
    try {
      // Highlighting runs in one go: past the cap the lines stay plain, so a big file opens fast.
      const all = text.replace(/\n$/, "");
      return highlightLines(lines().length > HIGHLIGHT_MAX ? all.split("\n", HIGHLIGHT_MAX).join("\n") : all, lang);
    } catch {
      return undefined;
    }
  });

  const [sel, setSel] = createSignal<[number, number] | null>(null);
  const select = (a: number, b: number) => setSel([Math.min(a, b), Math.max(a, b)]);
  const label = () => {
    const s = sel();
    return s ? linesLabel(lines().slice(s[0], s[1] + 1)) : "";
  };
  const askAbout = (whole: boolean, fresh: boolean) => {
    const what = whole ? "" : `, ${label()}`;
    setSel(null);
    ask(p.target, `About ${file()}${what}:`, fresh);
  };
  const editAt = (whole: boolean) => {
    const s = sel();
    setSel(null);
    edit(p.target, file(), !whole && s ? s[0] + 1 : undefined);
  };
  const agent = () => askable(p.target);
  const startable = () => canStart(p.target);

  let scroller!: HTMLDivElement;
  let restored = false;
  createEffect(() => {
    if (content.state !== "ready" || restored) return;
    restored = true;
    queueMicrotask(() => (scroller.scrollTop = scrolls.get(diffId(p.target)) ?? 0));
  });
  const onKey = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "e" && startable()) editAt(false);
    else if (!sel()) return;
    else if (e.key === "Escape") setSel(null);
    else if ((e.key === "a" && agent()) || (e.key === "n" && startable())) askAbout(false, e.key === "n");
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div class="flex h-full min-h-0 flex-col bg-bg outline-none" tabIndex={-1} onKeyDown={onKey} ref={(el) => queueMicrotask(() => el.focus())}>
      <header class="flex flex-wrap items-center gap-2 border-b border-line px-5 py-3">
        <File size={16} class="text-fg-3" />
        <h2 class="min-w-0 flex-1 truncate font-mono text-base text-fg" title={file()}>
          {file()}
        </h2>
        <Show when={p.changed}>
          <Button size="sm" variant="secondary" onClick={() => openDiff({ workspace: p.target.workspace, path: p.target.path, file: file(), title: file() })} title="Show the uncommitted changes in this file">
            <FileDiff size={13} /> Diff
          </Button>
        </Show>
        <Show when={startable()}>
          <Button size="sm" variant="secondary" onClick={() => editAt(true)} kbd="e" title="Open the file in $EDITOR">
            <Code size={13} /> Edit
          </Button>
        </Show>
        <MenuButton
          label={`Ask ${agentLabel()} about this file`}
          icon={<Juggle size={15} />}
          align="right"
          items={[
            ...(agent() ? [{ label: `Ask ${agent()!.title}`, icon: <Juggle size={14} />, run: () => askAbout(true, false) }] : []),
            ...(startable() ? [{ label: `Ask a new ${agentLabel()}`, icon: <Plus size={14} />, run: () => askAbout(true, true) }] : []),
          ]}
        />
        <IconButton label="Refresh" onClick={() => refetch()}>
          <Show when={content.loading} fallback={<Refresh size={15} />}>
            <Spinner size={13} />
          </Show>
        </IconButton>
        <IconButton label="Close (Esc)" onClick={p.onClose}>
          <X size={16} />
        </IconButton>
      </header>
      <div class="min-h-0 flex-1 overflow-y-auto" ref={scroller} onScroll={(e) => scrolls.set(diffId(p.target), e.currentTarget.scrollTop)}>
        <Show when={content.latest || !content.loading} fallback={<div class="flex flex-col gap-2 p-5">{[0, 1, 2, 3].map(() => <div class="skeleton h-6" />)}</div>}>
          <Show when={!content.error} fallback={<div class="p-5 text-danger">{String(content.error)}</div>}>
            <Show when={content.latest?.text != null} fallback={<div class="px-4 py-10 text-center text-fg-3">{content.latest?.binary ? "Binary file" : "The file is larger than 1 MB. Open it in $EDITOR."}</div>}>
              <Show when={lines().length && content.latest!.text} fallback={<div class="px-4 py-10 text-center text-fg-3">Empty file</div>}>
                <div class="py-2">
                  <Show when={html() && lines().length > HIGHLIGHT_MAX}>
                    <div class="px-4 pb-2 text-sm text-fg-3">Colors stop after line {HIGHLIGHT_MAX.toLocaleString()} to keep the file fast.</div>
                  </Show>
                  <ReviewDiff
                    plain
                    lines={lines()}
                    html={html()}
                    split={false}
                    sel={sel()}
                    onPick={(i, extend) => {
                      const s = sel();
                      select(extend && s ? s[0] : i, i);
                    }}
                    onSelect={select}
                    has={(i) => sel()?.[1] === i}
                    after={() => (
                      <div class="flex flex-wrap items-center gap-2 font-sans animate-pop-in">
                        <span class="text-sm text-fg-3">{label()}</span>
                        <Show when={agent()}>
                          {(a) => (
                            <Button size="sm" variant="primary" onClick={() => askAbout(false, false)} kbd="a" title={`Type these lines in ${a().title}'s input, unsent`}>
                              <Juggle size={13} /> Ask {agentLabel()}
                            </Button>
                          )}
                        </Show>
                        <Show when={startable()}>
                          <Button size="sm" variant={agent() ? "secondary" : "primary"} onClick={() => askAbout(false, true)} kbd="n" title="Start a new Claude here and type these lines in its input, unsent">
                            <Plus size={13} /> New Claude
                          </Button>
                          <Button size="sm" variant="secondary" onClick={() => editAt(false)} kbd="e" title="Open the file in $EDITOR at these lines">
                            <Code size={13} /> Editor
                          </Button>
                        </Show>
                        <Button size="sm" variant="ghost" onClick={() => setSel(null)} title="Clear the selection (Esc)">
                          <X size={13} />
                        </Button>
                      </div>
                    )}
                  />
                </div>
              </Show>
            </Show>
          </Show>
        </Show>
      </div>
    </div>
  );
}
