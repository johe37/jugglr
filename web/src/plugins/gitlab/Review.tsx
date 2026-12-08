import { For, Show } from "solid-js";
import type { Mr, Workspace } from "../../api";
import { allMrs, pipelineTone } from "../../gitlab";
import { act, ask, diffId, go, isBusy, openDiff, state, type DiffTarget, type MrPart } from "../../store";
import { MrDetail } from "../../components/Gitlab";
import { JobMark } from "../../components/MrPipeline";
import { ReviewChat, type DetailTab } from "../../components/MrReview";
import { External, Git, Gitlab, Juggle, Pipeline, Plus } from "../../components/icons";
import { Badge, Button, Empty, SectionTitle } from "../../components/ui";
import { cls } from "../../util";

export type Forge = "gitlab" | "github";

/** The words a forge uses, so the page says "merge request" on GitLab and "pull request" on GitHub. */
export const FORGE = {
  gitlab: { name: "GitLab", item: "merge request", short: "MR", ref: "!" },
  github: { name: "GitHub", item: "pull request", short: "PR", ref: "#" },
} as const;

// The hub only knows GitLab so far, and only the remote names, not their URLs.
export function forgeOf(ws: Workspace): Forge | null {
  if (ws.mr) return ws.mr.url.includes("github.com") ? "github" : "gitlab";
  return state.gitlab.enabled && ws.git?.remotes.length ? "gitlab" : null;
}

const PART_LABEL: Record<MrPart, string> = { overview: "Overview", commits: "Commits", changes: "Changes", pipeline: "Pipeline", chat: "Pair review" };

/** Open a part of the workspace's MR as a tab in the workspace, next to its terminals. Without show, the tab opens behind the one on screen. */
export function openMrPart(ws: Workspace, mr: Mr, part: MrPart, show = true) {
  const f = FORGE[forgeOf(ws) ?? "gitlab"];
  openDiff({ workspace: ws.name, path: ws.path, file: null, title: `${f.ref}${mr.iid} ${PART_LABEL[part]}`, kind: "gitlab", item: mr.key, part }, false, show);
}

const goMr = (mr: Mr) => go({ view: "gitlab", key: mr.key });

/** The workspace's MR in its header: a way back to it in the GitLab view. */
export function MrChip(p: { ws: Workspace }) {
  return (
    <Show when={p.ws.mr}>
      {(mr) => {
        const f = () => FORGE[forgeOf(p.ws) ?? "gitlab"];
        const tone = () => (mr().pipeline ? pipelineTone(mr().pipeline) : null);
        return (
          <button
            type="button"
            onClick={() => goMr(mr())}
            class="inline-flex h-5 min-w-0 max-w-72 shrink items-center gap-1 rounded-md bg-accent-soft px-1.5 text-xs font-medium text-accent hover:brightness-110"
            title={`${f().ref}${mr().iid} ${mr().title}\nGo to it in the ${f().name} view`}
          >
            <Gitlab size={12} class="shrink-0" />
            <span class="shrink-0 tabular-nums">
              {f().ref}
              {mr().iid}
            </span>
            <span class="hidden truncate font-normal xl:inline">{mr().title}</span>
            <Show when={tone()}>
              {(t) => <span class={cls("size-1.5 shrink-0 rounded-full", t() === "add" ? "bg-add" : t() === "danger" ? "bg-danger" : t() === "waiting" ? "bg-waiting" : "bg-fg-3")} title={`Pipeline ${mr().pipeline}`} />}
            </Show>
            <Show when={mr().threads.length}>
              <span class="shrink-0 tabular-nums text-waiting" title="Open threads">
                {mr().threads.length}
              </span>
            </Show>
          </button>
        );
      }}
    </Show>
  );
}

function Row(p: { label: string; children: any; onClick?: () => void }) {
  return (
    <button
      type="button"
      disabled={!p.onClick}
      onClick={p.onClick}
      class="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-sm enabled:hover:bg-hover"
    >
      <span class="w-20 shrink-0 text-fg-3">{p.label}</span>
      <span class="flex min-w-0 flex-1 items-center gap-1.5 text-fg">{p.children}</span>
    </button>
  );
}

/** The branch's merge or pull request: its state at a glance, and its parts as tabs in the workspace. */
export function ReviewPanel(p: { ws: Workspace }) {
  const f = () => FORGE[forgeOf(p.ws) ?? "gitlab"];
  const g = () => p.ws.git;
  const pushed = () => !!g()?.branch && !!g()!.upstream?.endsWith(`/${g()!.branch}`);
  const canOpen = () => state.gitlab.enabled && pushed() && !["main", "master"].includes(g()!.branch!);
  const openMr = () =>
    ask({
      title: `Open a draft ${f().item} for ${g()!.branch}?`,
      body: "The title and description come from the commits.",
      confirm: "Open",
      run: () => act({ type: "open_mr", workspace: p.ws.name }, { key: `open_mr:${p.ws.name}` }),
    });
  return (
    <Show
      when={p.ws.mr}
      fallback={
        <Empty icon={<Git size={22} />} title={`No ${f().item} yet`} class="p-6">
          <Show when={canOpen()} fallback={<span>Push the branch first. Then you can open a {f().item} here.</span>}>
            <Button size="sm" variant="secondary" class="mt-2" loading={isBusy(`open_mr:${p.ws.name}`)} onClick={openMr}>
              <Plus size={13} /> Open draft {f().short}
            </Button>
          </Show>
        </Empty>
      }
    >
      {(mr) => {
        const failed = () => mr().jobs.filter((j) => j.status === "failed");
        return (
          <div class="flex flex-col">
            <section class="border-b border-line p-3">
              <div class="flex items-start gap-2">
                <div class="min-w-0 flex-1">
                  <div class="text-base font-medium leading-snug text-fg">
                    <span class="text-fg-3">
                      {f().ref}
                      {mr().iid}
                    </span>{" "}
                    {mr().title}
                  </div>
                  <div class="mt-0.5 text-xs text-fg-3">
                    {mr().project} · by {mr().author}
                  </div>
                </div>
                <button type="button" onClick={() => goMr(mr())} class="grid size-7 shrink-0 place-items-center rounded-md text-fg-3 hover:bg-hover hover:text-fg" title={`Go to it in the ${f().name} view`}>
                  <Gitlab size={13} />
                </button>
                <a href={mr().url} target="_blank" rel="noopener" class="grid size-7 shrink-0 place-items-center rounded-md text-fg-3 hover:bg-hover hover:text-fg" title={`Open on ${f().name}`}>
                  <External size={13} />
                </a>
              </div>
              <div class="mt-2 flex flex-col">
                <Row label="State">
                  <Show when={mr().draft} fallback={<span>{mr().state}</span>}>
                    <Badge>Draft</Badge>
                  </Show>
                  <Show when={mr().merge_status === "mergeable"}>
                    <Badge tone="add">Mergeable</Badge>
                  </Show>
                </Row>
                <Row label="Approvals">
                  <Show when={mr().approved} fallback={<span class="text-fg-2">Not approved</span>}>
                    <Badge tone="add">Approved</Badge>
                  </Show>
                  <span class="truncate text-fg-3">{mr().approved_by.join(", ")}</span>
                </Row>
                <Row label="Pipeline" onClick={mr().pipeline ? () => openMrPart(p.ws, mr(), "pipeline") : undefined}>
                  <Show when={mr().pipeline} fallback={<span class="text-fg-3">None</span>}>
                    <Badge tone={pipelineTone(mr().pipeline)}>
                      <Pipeline size={11} /> {mr().pipeline}
                    </Badge>
                    <Show when={failed().length}>
                      <span class="truncate text-danger">{failed().map((j) => j.name).join(", ")}</span>
                    </Show>
                  </Show>
                </Row>
              </div>
            </section>

            <section class="border-b border-line p-3">
              <div class="grid grid-cols-2 gap-1.5">
                <Button size="sm" variant="secondary" onClick={() => openMrPart(p.ws, mr(), "overview")}>
                  Overview
                </Button>
                <Button size="sm" variant="secondary" onClick={() => openMrPart(p.ws, mr(), "changes")}>
                  Changes
                </Button>
                <Button size="sm" variant="secondary" onClick={() => openMrPart(p.ws, mr(), "commits")}>
                  Commits
                </Button>
                <Button size="sm" variant="secondary" onClick={() => openMrPart(p.ws, mr(), "chat")}>
                  <Juggle size={13} /> Pair review
                </Button>
              </div>
            </section>

            <section class="p-3">
              <div class="mb-1 px-1">
                <SectionTitle count={mr().threads.length}>Open threads</SectionTitle>
              </div>
              <Show when={mr().threads.length} fallback={<div class="px-1 text-sm text-fg-3">No open threads.</div>}>
                <ul class="flex flex-col">
                  <For each={mr().threads}>
                    {(t) => (
                      <li>
                        <button type="button" class="flex w-full flex-col gap-0.5 rounded-md px-1.5 py-1.5 text-left hover:bg-hover" onClick={() => openMrPart(p.ws, mr(), "overview")}>
                          <span class="flex items-center gap-1.5 text-xs text-fg-3">
                            <span class="font-medium text-fg-2">{t.notes[0]?.author}</span>
                            <Show when={t.path}>
                              <span class="truncate font-mono">
                                {t.path}
                                {t.line ? `:${t.line}` : ""}
                              </span>
                            </Show>
                            <Show when={t.notes.length > 1}>
                              <span class="ml-auto shrink-0">{t.notes.length - 1} replies</span>
                            </Show>
                          </span>
                          <span class="line-clamp-2 break-words text-sm text-fg">{t.notes[0]?.body}</span>
                        </button>
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
            </section>
          </div>
        );
      }}
    </Show>
  );
}

/** The pipeline of the branch's MR, for the workspace's Pipelines tab. */
export function RemotePipeline(p: { ws: Workspace }) {
  return (
    <Show when={p.ws.mr}>
      {(mr) => (
        <div class="px-3 pb-3">
          <button type="button" class="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-sm hover:bg-hover" onClick={() => openMrPart(p.ws, mr(), "pipeline")} title="Open the pipeline as a tab">
            <Badge tone={pipelineTone(mr().pipeline)}>
              <Pipeline size={11} /> {mr().pipeline}
            </Badge>
            <span class="truncate text-fg-2">
              !{mr().iid} · {mr().jobs.length} jobs
            </span>
          </button>
          <div class="mt-1 flex flex-wrap gap-x-2 gap-y-1 px-1.5">
            <For each={mr().jobs.filter((j) => j.status === "failed" || j.status === "running")}>
              {(j) => (
                <span class="flex items-center gap-1 text-xs text-fg-2" title={`${j.stage}: ${j.status}`}>
                  <JobMark status={j.status} /> {j.name}
                </span>
              )}
            </For>
          </div>
        </div>
      )}
    </Show>
  );
}

/** A part of an MR as a tab in its workspace. */
export function MrTab(p: { target: DiffTarget; onClose: () => void }) {
  const mr = () => allMrs().find((m) => m.key === p.target.item);
  return (
    <Show when={mr()} fallback={<Empty icon={<Git size={22} />} title="It is gone" class="h-full">It was merged, closed or left your lists.</Empty>}>
      {(m) => (
        <Show when={p.target.part !== "chat"} fallback={<ReviewChat mr={m()} onClose={p.onClose} />}>
          <div class="h-full overflow-y-auto">
            <MrDetail mr={m()} id={diffId(p.target)} part={(p.target.part ?? "overview") as DetailTab} />
          </div>
        </Show>
      )}
    </Show>
  );
}
