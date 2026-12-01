import { For, Show, createSignal } from "solid-js";
import { getJSON, type Commit, type Stash, type Workspace } from "../api";
import { act, ask, isBusy, openDiff, toast } from "../store";
import { cls } from "../util";
import { ArrowUp, Check, Chevron, FileDiff, More, Trash } from "./icons";
import { FILE_TONE, MenuItem, Popup } from "./Commits";
import { Ago, SectionTitle, Spinner } from "./ui";

const asCommit = (s: Stash): Commit => ({ sha: s.sha, short: s.short, title: s.message, message: "", author: s.branch ? `stash on ${s.branch}` : "stash", created: s.created });

export function Stashes(p: { ws: Workspace }) {
  const [open, setOpen] = createSignal(true);
  const [all, setAll] = createSignal(false);
  const [expanded, setExpanded] = createSignal<Set<string>>(new Set());
  const [files, setFiles] = createSignal<Record<string, [string, string][] | undefined>>({});
  const [menu, setMenu] = createSignal<{ x: number; y: number; s: Stash } | null>(null);
  const stashes = () => p.ws.git?.stashes ?? [];
  const branch = () => p.ws.git?.branch ?? "(no branch)";
  const others = () => stashes().filter((s) => s.branch !== branch()).length;
  const shown = () => (all() ? stashes() : stashes().filter((s) => s.branch === branch()));
  const key = () => `git:${p.ws.name}`;

  const toggle = (sha: string) => {
    const s = new Set(expanded());
    if (s.has(sha)) s.delete(sha);
    else {
      s.add(sha);
      if (!files()[sha])
        getJSON<[string, string][]>(`/api/commits/files?path=${encodeURIComponent(p.ws.path)}&sha=${sha}`).then(
          (f) => setFiles((all) => ({ ...all, [sha]: f })),
          (e) => toast(`Could not list files: ${(e as Error).message}`, true),
        );
    }
    setExpanded(s);
  };
  const show = (s: Stash, file: string | null, preview = true) => openDiff({ workspace: p.ws.name, path: p.ws.path, file, title: `Stash: ${s.message}`, commit: asCommit(s) }, preview);
  const apply = (s: Stash, pop: boolean) => void act({ type: "stash_apply", workspace: p.ws.name, sha: s.sha, pop }, { key: key() });
  const commit = (s: Stash) =>
    ask({
      title: `Commit “${s.message}” again?`,
      body: `It becomes a commit on ${branch()} with its old message and author, and leaves the stash. Your checkout must have no uncommitted changes.`,
      confirm: "Commit",
      run: () => void act({ type: "stash_commit", workspace: p.ws.name, sha: s.sha }, { key: key() }),
    });
  const drop = (s: Stash) =>
    ask({
      title: `Drop the stash “${s.message}”?`,
      body: "Its changes are thrown away. This cannot be undone here.",
      confirm: "Drop",
      danger: true,
      run: () => void act({ type: "stash_drop", workspace: p.ws.name, sha: s.sha }, { key: key() }),
    });

  return (
    <Show when={stashes().length}>
      <section class="shrink-0 border-t border-line p-3">
        <div class="mb-1 flex items-center gap-1 px-1">
          <SectionTitle class="flex-1" count={shown().length} open={open()} onToggle={() => setOpen(!open())}>
            Stashes
          </SectionTitle>
          <Show when={others()}>
            <button
              class="rounded px-1 text-xs text-fg-3 hover:bg-hover hover:text-fg"
              aria-pressed={all()}
              title={all() ? `Show only the stashes made on ${branch()}` : "Every worktree of the repo shares the stashes"}
              onClick={() => (setAll(!all()), setOpen(true))}
            >
              {all() ? "This branch" : `+${others()} on other branches`}
            </button>
          </Show>
        </div>
        <Show when={open()}>
          <div class="flex flex-col">
            <For each={shown()} fallback={<div class="px-1 text-sm text-fg-3">No stashes on {branch()}</div>}>
              {(s) => (
                <div>
                  <div
                    class={cls("group flex min-w-0 items-start gap-1 rounded-md px-1 py-1 hover:bg-hover", menu()?.s.sha === s.sha && "bg-hover")}
                    onContextMenu={(e) => (e.preventDefault(), setMenu({ x: e.clientX, y: e.clientY, s }))}
                  >
                    <button
                      class="mt-0.5 grid size-4 shrink-0 place-items-center text-fg-3 hover:text-fg"
                      aria-label={expanded().has(s.sha) ? "Hide files" : "Show files"}
                      aria-expanded={expanded().has(s.sha)}
                      onClick={() => toggle(s.sha)}
                    >
                      <Chevron size={12} class={cls("transition-transform", expanded().has(s.sha) && "rotate-90")} />
                    </button>
                    <button class="min-w-0 flex-1 text-left" title={s.message} onClick={() => show(s, null)} onDblClick={() => show(s, null, false)}>
                      <div class="truncate text-sm text-fg">{s.message}</div>
                      <div class="flex min-w-0 items-center gap-1 text-xs text-fg-3">
                        <span class="font-mono">{s.short}</span>
                        <Show when={s.from_commit}>
                          <span class="text-working" title="A commit moved to the stash">commit</span>
                        </Show>
                        <span class="min-w-0 truncate">
                          <Show when={s.branch !== branch()}>
                            · <span class="font-mono">{s.branch ?? "?"}</span>{" "}
                          </Show>
                          · <Ago ts={s.created} suffix />
                        </span>
                      </div>
                    </button>
                    <div class="mt-0.5 flex shrink-0 items-center gap-0.5 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100">
                      <button
                        class="grid size-5 place-items-center rounded text-fg-3 hover:bg-raised hover:text-fg disabled:opacity-40"
                        disabled={isBusy(key())}
                        aria-label="Pop"
                        title="Pop: put the changes back and drop the stash"
                        onClick={() => apply(s, true)}
                      >
                        <ArrowUp size={12} />
                      </button>
                      <button
                        class="grid size-5 place-items-center rounded text-fg-3 hover:bg-raised hover:text-fg"
                        aria-label="More"
                        aria-haspopup="menu"
                        onClick={(e) => {
                          const r = e.currentTarget.getBoundingClientRect();
                          setMenu({ x: r.left, y: r.bottom + 4, s });
                        }}
                      >
                        <More size={12} />
                      </button>
                    </div>
                  </div>
                  <Show when={expanded().has(s.sha)}>
                    <div class="mb-1 ml-5 flex flex-col">
                      <Show when={files()[s.sha]} fallback={<div class="px-1.5 py-0.5"><Spinner size={12} /></div>}>
                        {(list) => (
                          <For each={list()} fallback={<div class="px-1.5 py-0.5 text-sm text-fg-3">No files</div>}>
                            {([code, file]) => {
                              const i = file.lastIndexOf("/");
                              return (
                                <button class="flex min-w-0 items-center gap-2 rounded-md px-1.5 py-0.5 text-left hover:bg-hover" title={file} onClick={() => show(s, file)} onDblClick={() => show(s, file, false)}>
                                  <span class={cls("w-3 shrink-0 text-center font-mono text-xs font-semibold", FILE_TONE[code] ?? "text-fg-2")}>{code}</span>
                                  <span class="min-w-0 truncate font-mono text-sm">
                                    <span class="text-fg">{file.slice(i + 1)}</span>
                                    <Show when={i > 0}>
                                      <span class="ml-1.5 text-fg-3">{file.slice(0, i)}</span>
                                    </Show>
                                  </span>
                                </button>
                              );
                            }}
                          </For>
                        )}
                      </Show>
                    </div>
                  </Show>
                </div>
              )}
            </For>
          </div>
        </Show>
        <Show when={menu()} keyed>
          {(m) => {
            const close = () => setMenu(null);
            return (
              <Popup at={m} onClose={close} class="min-w-[12rem]">
                <div role="menu">
                  <MenuItem icon={<FileDiff size={14} />} label="Show changes" run={() => show(m.s, null)} close={close} />
                  <div class="my-1 h-px bg-line" />
                  <MenuItem icon={<ArrowUp size={14} />} label="Pop" run={() => apply(m.s, true)} close={close} />
                  <MenuItem label="Apply, keep the stash" run={() => apply(m.s, false)} close={close} />
                  <Show when={m.s.from_commit}>
                    <MenuItem icon={<Check size={14} />} label="Commit it again" run={() => commit(m.s)} close={close} />
                  </Show>
                  <div class="my-1 h-px bg-line" />
                  <MenuItem icon={<Trash size={14} />} label="Drop stash" run={() => drop(m.s)} close={close} />
                </div>
              </Popup>
            );
          }}
        </Show>
      </section>
    </Show>
  );
}

/** Ask what to stash, with an optional message: files limits it to them. */
export function askStash(ws: Workspace, files?: string[]) {
  const list = ws.git?.files ?? [];
  const untracked = list.some((f) => f.code === "??");
  const staged = list.some((f) => f.code[0] !== "." && f.code[0] !== "?");
  const one = files?.length === 1 ? files[0].replace(/\/$/, "").split("/").pop() : null;
  const choices = files ? undefined : ["Tracked changes", ...(untracked ? ["With untracked files"] : []), ...(staged ? ["Only staged"] : [])];
  ask({
    title: one ? `Stash ${one}?` : files ? `Stash ${files.length} files?` : "Stash the changes?",
    body: files ? "Their changes go to the stash. Pop it to get them back." : "The changes go to the stash. Pop it to get them back. Every worktree of the repo shares the stash.",
    confirm: "Stash",
    choices: choices && choices.length > 1 ? choices : undefined,
    input: { placeholder: "Message (optional)", optional: true },
    run: (message, choice) => {
      const what = files ? "all" : choice === "With untracked files" ? "all" : choice === "Only staged" ? "staged" : "tracked";
      void act({ type: "stash", workspace: ws.name, message: message ?? "", what, files: files ?? [] }, { key: `git:${ws.name}` });
    },
  });
}
