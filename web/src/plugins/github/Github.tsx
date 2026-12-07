import { For, Show } from "solid-js";
import type { GithubItem, Workspace } from "../../api";
import { pipelineTone } from "../../gitlab";
import { JobMark } from "../../components/MrPipeline";
import { External, Github as GithubIcon, Pipeline, Plus, Refresh } from "../../components/icons";
import { Ago, Badge, Button, Empty, SectionTitle } from "../../components/ui";
import { act, isBusy, state } from "../../store";

const REVIEW: Record<string, { text: string; tone: "add" | "danger" | "neutral" }> = {
  APPROVED: { text: "Approved", tone: "add" },
  CHANGES_REQUESTED: { text: "Changes requested", tone: "danger" },
  REVIEW_REQUIRED: { text: "Review required", tone: "neutral" },
};

const refresh = () => act({ type: "github_refresh" }, { key: "github_refresh" });

function ItemRow(p: { item: GithubItem; pr?: boolean }) {
  return (
    <li>
      <a href={p.item.url} target="_blank" rel="noopener" class="group flex items-start gap-3 rounded-lg px-3 py-2 hover:bg-hover">
        <div class="min-w-0 flex-1">
          <div class="text-base leading-snug text-fg">
            {p.item.title}
            <Show when={p.item.draft}>
              <Badge class="ml-2">Draft</Badge>
            </Show>
          </div>
          <div class="mt-0.5 flex flex-wrap items-center gap-x-2 text-sm text-fg-3">
            <span>
              {p.item.repo}#{p.item.number}
            </span>
            <span>by {p.item.author}</span>
            <Ago ts={Date.parse(p.item.updated) / 1000} suffix />
            <For each={p.item.labels}>{(l) => <Badge>{l}</Badge>}</For>
          </div>
        </div>
        <External size={14} class="mt-1 shrink-0 text-fg-3 opacity-0 group-hover:opacity-100" />
      </a>
    </li>
  );
}

function Group(p: { title: string; items: GithubItem[]; empty: string }) {
  return (
    <section>
      <SectionTitle class="mb-1 px-3" count={p.items.length}>
        {p.title}
      </SectionTitle>
      <Show when={p.items.length} fallback={<p class="px-3 py-2 text-sm text-fg-3">{p.empty}</p>}>
        <ul class="flex flex-col">
          <For each={p.items}>{(it) => <ItemRow item={it} />}</For>
        </ul>
      </Show>
    </section>
  );
}

/** Pull requests and issues on GitHub that wait for you. */
export function GithubView() {
  const g = () => state.github;
  return (
    <div class="mx-auto w-full max-w-4xl px-4 pb-24 pt-6 sm:px-8">
      <header class="mb-6 flex flex-wrap items-end gap-3">
        <div class="mr-auto">
          <h1 class="text-xl font-semibold tracking-[-0.02em] text-fg">GitHub</h1>
          <p class="mt-0.5 text-fg-2">Pull requests and issues that wait for you.</p>
        </div>
        <Button variant="secondary" size="sm" loading={isBusy("github_refresh")} onClick={refresh}>
          <Refresh size={13} /> Refresh
        </Button>
      </header>
      <Show when={g()} fallback={<Empty icon={<GithubIcon size={22} />} title="Loading GitHub…" />}>
        {(g) => (
          <div class="flex flex-col gap-6">
            <For each={g().errors}>{(e) => <div class="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">{e[0]}: {e[1]}</div>}</For>
            <Show when={!g().loading} fallback={<p class="px-3 text-sm text-fg-3">Asking GitHub…</p>}>
              <Group title="Review requests" items={g().reviews} empty="No pull requests wait for your review." />
              <Group title="Your pull requests" items={g().authored} empty="You have no open pull requests." />
              <Group title="Assigned issues" items={g().issues} empty="No open issues are assigned to you." />
            </Show>
          </div>
        )}
      </Show>
    </div>
  );
}

/** The branch's pull request: its state, review and checks. */
export function PrPanel(p: { ws: Workspace }) {
  const g = () => p.ws.git;
  const pushed = () => !!g()?.branch && !!g()!.upstream?.endsWith(`/${g()!.branch}`);
  const compare = () => (p.ws.forge?.repo && g()?.branch ? `https://github.com/${p.ws.forge.repo}/compare/${encodeURIComponent(g()!.branch!)}?expand=1` : null);
  const canOpen = () => pushed() && !["main", "master"].includes(g()!.branch!) && !!compare();
  return (
    <Show
      when={p.ws.pr}
      fallback={
        <Empty icon={<GithubIcon size={22} />} title="No pull request yet" class="p-6">
          <Show when={canOpen()} fallback={<span>Push the branch first. Then you can open a pull request here.</span>}>
            <a href={compare()!} target="_blank" rel="noopener" class="mt-2 inline-flex">
              <Button size="sm" variant="secondary">
                <Plus size={13} /> Open a pull request
              </Button>
            </a>
          </Show>
        </Empty>
      }
    >
      {(pr) => (
        <div class="flex flex-col">
          <section class="border-b border-line p-3">
            <div class="flex items-start gap-2">
              <div class="min-w-0 flex-1">
                <div class="text-base font-medium leading-snug text-fg">
                  <span class="text-fg-3">#{pr().number}</span> {pr().title}
                </div>
                <div class="mt-0.5 text-xs text-fg-3">
                  {p.ws.forge?.repo} · by {pr().author}
                </div>
              </div>
              <a href={pr().url} target="_blank" rel="noopener" class="grid size-7 shrink-0 place-items-center rounded-md text-fg-3 hover:bg-hover hover:text-fg" title="Open on GitHub">
                <External size={13} />
              </a>
            </div>
            <div class="mt-2 flex flex-wrap items-center gap-1.5">
              <Show when={pr().draft} fallback={<Badge>{pr().state}</Badge>}>
                <Badge>Draft</Badge>
              </Show>
              <Show when={REVIEW[pr().review ?? ""]}>{(r) => <Badge tone={r().tone}>{r().text}</Badge>}</Show>
              <Show when={pr().mergeable === "CONFLICTING"}>
                <Badge tone="danger">Conflicts</Badge>
              </Show>
              <Show when={pr().comments}>
                <span class="text-xs text-fg-3">{pr().comments} comments</span>
              </Show>
            </div>
          </section>
          <section class="p-3">
            <Checks ws={p.ws} />
          </section>
        </div>
      )}
    </Show>
  );
}

/** The PR's checks, for the Review tab and the workspace's Pipelines tab. */
export function Checks(p: { ws: Workspace }) {
  return (
    <Show when={p.ws.pr}>
      {(pr) => (
        <div class="flex flex-col">
          <div class="mb-1 flex items-center gap-2 px-1">
            <SectionTitle count={pr().checks.length}>Checks</SectionTitle>
            <Show when={pr().status}>
              <Badge tone={pipelineTone(pr().status)} class="ml-auto">
                <Pipeline size={11} /> {pr().status}
              </Badge>
            </Show>
          </div>
          <Show when={pr().checks.length} fallback={<div class="px-1 text-sm text-fg-3">No checks.</div>}>
            <ul class="flex flex-col">
              <For each={pr().checks}>
                {(c) => (
                  <li>
                    <a href={c.url ?? pr().url} target="_blank" rel="noopener" class="flex items-center gap-2 rounded-md px-1.5 py-1 text-sm hover:bg-hover" title={c.status}>
                      <span class="grid w-4 shrink-0 place-items-center">
                        <JobMark status={c.status} />
                      </span>
                      <span class="min-w-0 flex-1 truncate text-fg">{c.name}</span>
                    </a>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </div>
      )}
    </Show>
  );
}
