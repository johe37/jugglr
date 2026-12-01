import { For, Show, createResource, createSignal } from "solid-js";
import { getJSON, type Workspace } from "../api";
import { act, go, isBusy, tilde } from "../store";
import { cls } from "../util";
import { ChevronDown, Code, Refresh } from "./icons";
import { Button, IconButton } from "./ui";

type MemoryFile = { path: string; scope: string; exists: boolean; conditional: boolean; text: string };

/** The CLAUDE.md, AGENTS.md and rule files Claude Code loads in the workspace, in load order, to read and edit. */
export function MemoryPanel(p: { ws: Workspace }) {
  const [list, { refetch }] = createResource(
    () => p.ws.path,
    (path) => getJSON<{ files: MemoryFile[] }>(`/api/memory?path=${encodeURIComponent(path)}`),
  );
  // By path, so a file stays open when the list reloads after a save.
  const [opened, setOpened] = createSignal(new Set<string>());
  const toggle = (path: string) => setOpened((o) => (o.delete(path) || o.add(path), new Set(o)));
  return (
    <div class="flex flex-col gap-1 p-2">
      <div class="flex items-center gap-2 px-1 pb-1 text-xs text-fg-3">
        <span class="flex-1">Loaded by Claude in this workspace, the most specific last.</span>
        <IconButton label="Reload" onClick={() => refetch()}>
          <Refresh size={13} />
        </IconButton>
      </div>
      <For each={list.latest?.files ?? []}>{(f) => <MemoryEntry ws={p.ws} file={f} reload={refetch} open={opened().has(f.path)} toggle={() => toggle(f.path)} />}</For>
    </div>
  );
}

function MemoryEntry(p: { ws: Workspace; file: MemoryFile; reload: () => void; open: boolean; toggle: () => void }) {
  const [text, setText] = createSignal(p.file.text);
  const changed = () => text() !== p.file.text;
  const save = async () => {
    const r = await act({ type: "save_memory", workspace: p.ws.name, file: p.file.path, old: p.file.text, text: text() }, { key: `memory:${p.file.path}` });
    if (r.ok) p.reload();
  };
  const edit = async () => {
    const r = await act({ type: "open_memory", workspace: p.ws.name, file: p.file.path });
    if (r.ok && r.window) go({ view: "workspace", name: p.ws.name, window: r.window });
  };
  return (
    <div class="rounded-lg">
      <button class="flex w-full items-center gap-2 rounded-lg px-1 py-1 text-left text-sm hover:bg-hover" aria-expanded={p.open} onClick={p.toggle}>
        <ChevronDown size={13} class={cls("shrink-0 text-fg-3 transition-transform", !p.open && "-rotate-90")} />
        <span class="shrink-0 rounded bg-hover px-1.5 text-xs text-fg-3">{p.file.scope}</span>
        <span class={cls("min-w-0 flex-1 truncate font-mono text-xs", !p.file.exists && "text-fg-3")} title={p.file.path}>
          {tilde(p.file.path)}
        </span>
        <Show when={!p.file.exists}>
          <span class="shrink-0 text-xs text-fg-3">not created</span>
        </Show>
        <Show when={p.file.conditional}>
          <span class="shrink-0 text-xs text-fg-3" title="Loads only when Claude works on files matching its paths">by path</span>
        </Show>
      </button>
      <Show when={p.open}>
        <div class="flex flex-col gap-2 px-1 pb-2 pt-1">
          <textarea
            class="min-h-40 w-full resize-y rounded-lg border border-line bg-panel p-2 font-mono text-xs leading-relaxed"
            rows={Math.min(24, Math.max(8, text().split("\n").length + 1))}
            spellcheck={false}
            aria-label={`Contents of ${p.file.path}`}
            value={text()}
            onInput={(e) => setText(e.currentTarget.value)}
          />
          <div class="flex gap-2">
            <Button variant="approve" size="sm" disabled={!changed()} loading={isBusy(`memory:${p.file.path}`)} onClick={save}>
              Save
            </Button>
            <Button size="sm" disabled={!changed()} onClick={() => setText(p.file.text)}>
              Revert
            </Button>
            <Button size="sm" variant="ghost" class="ml-auto" onClick={edit}>
              <Code size={13} /> Editor
            </Button>
          </div>
        </div>
      </Show>
    </div>
  );
}
