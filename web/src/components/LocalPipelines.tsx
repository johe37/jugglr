import { For, Index, Match, Show, Switch, createEffect, createMemo, createResource, createRoot, createSignal, on, onCleanup, type Accessor } from "solid-js";
import { getJSON, type CiJob, type CiOptions, type CiPipeline, type Workspace } from "../api";
import { setPanelTab, showPanel, togglePanel } from "../layout";
import { act, agentLabel, agentRoute, go, isBusy, openDiff, route, setComposer, setDraft, state, type DiffTarget } from "../store";
import { cls } from "../util";
import { Branch, Download, Juggle, Pipeline, Play, Plus, Refresh, Stop, Trash, X } from "./icons";
import { JobLog, JobMark, Stages, Summary, duration, live, pillButton } from "./MrPipeline";
import { Ago, Badge, Button, IconButton, SectionTitle, Spinner } from "./ui";
import { VariableRows, type VarRow } from "./Variables";

const GLCI = "https://gitlab.com/gitlab-org/ci-cd/runner-tools/glci";

const q = (ws: string, rest: Record<string, string | number> = {}) =>
  new URLSearchParams({ workspace: ws, ...Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, String(v)])) }).toString();

type List = { data: Accessor<CiPipeline[] | undefined>; error: Accessor<unknown>; loading: Accessor<boolean>; reload: () => void };

/** One history per workspace, shared by the panel and the pipeline tabs. */
const lists = new Map<string, List>();
function pipelinesOf(ws: string): List {
  let l = lists.get(ws);
  if (!l) {
    l = createRoot(() => {
      const [r, { refetch }] = createResource(() => getJSON<{ pipelines: CiPipeline[] }>(`/api/ci/pipelines?${q(ws)}`).then((x) => x.pipelines));
      return { data: () => r.latest, error: () => r.error, loading: () => r.loading, reload: () => void refetch() };
    });
    lists.set(ws, l);
  }
  return l;
}

export function showPipelines() {
  if (!showPanel()) togglePanel();
  setPanelTab("ci");
}

const pipelineTarget = (ws: Workspace, id: number): DiffTarget => ({ workspace: ws.name, path: ws.path, file: null, title: `Pipeline #${id}`, kind: "pipeline", pipeline: id });

/** What the run form starts with, set by "Run again". */
const [drafts, setDrafts] = createSignal<Record<string, CiOptions>>({});

export function openRunForm(ws: Workspace, from?: CiOptions) {
  if (from) setDrafts((d) => ({ ...d, [ws.name]: from }));
  openDiff({ workspace: ws.name, path: ws.path, file: null, title: "Run pipeline", kind: "run" });
}

/** The kind of pipeline a context names, as GitLab's pipeline list would say it. */
function contextLabel(p: { context: string | null; mr_source: string | null; mr_target: string | null; preset?: string | null }) {
  const c = p.context ?? "";
  if (c === "merge_request" || (!c && (p.mr_source || p.mr_target))) return `Merge request${p.mr_source || p.mr_target ? ` ${p.mr_source ?? "HEAD"} → ${p.mr_target ?? "default"}` : ""}`;
  const [kind, name] = c.split("=", 2);
  if (name != null) return `${{ branch: "Branch", tag: "Tag", env: "Environment" }[kind] ?? kind} ${name}`;
  if (c) return `Preset ${c}`;
  return p.preset ? `Preset ${p.preset}` : "Push";
}

function optionsOf(p: CiPipeline): CiOptions {
  return { context: p.context, mr_source: p.mr_source, mr_target: p.mr_target, preset: p.preset };
}

function Missing() {
  return (
    <div class="rounded-xl border border-line bg-raised px-4 py-4 text-sm text-fg-2">
      <div class="mb-1 font-medium text-fg">glci is not installed</div>
      Local pipelines run with{" "}
      <a href={GLCI} target="_blank" rel="noopener" class="text-accent hover:underline">
        glci
      </a>
      , in Docker or Podman. Install it on the machine the hub runs on:
      <pre class="mt-2 overflow-x-auto rounded-lg bg-bg px-3 py-2 font-mono text-xs text-fg">curl -fsSL {GLCI}/-/raw/main/install.sh | bash</pre>
    </div>
  );
}

const notInstalled = (e: unknown) => e instanceof Error && e.message.startsWith("glci is not installed");

/** glci doctor's checks, to see why pipelines do not start. */
function Doctor(p: { ws: Workspace; onClose: () => void }) {
  const [r] = createResource(() => getJSON<{ ok: boolean; checks: { name: string; status: string; detail: string; hints?: string[] }[] }>(`/api/ci/doctor?${q(p.ws.name)}`));
  return (
    <div class="mb-3 rounded-xl border border-line bg-raised p-3 text-sm">
      <div class="mb-2 flex items-center gap-2">
        <span class="font-medium text-fg">glci doctor</span>
        <Show when={r.loading}>
          <Spinner size={11} />
        </Show>
        <IconButton label="Close" class="ml-auto size-6" onClick={p.onClose}>
          <X size={12} />
        </IconButton>
      </div>
      <Show when={r.error}>
        <div class="text-danger">{(r.error as Error).message}</div>
      </Show>
      <For each={r()?.checks}>
        {(c) => (
          <div class="py-1">
            <div class="flex items-start gap-2">
              <span class={cls("w-9 shrink-0 font-medium", c.status === "pass" ? "text-idle" : c.status === "warn" ? "text-waiting" : "text-danger")}>{c.status}</span>
              <span class="shrink-0 text-fg">{c.name}</span>
              <span class="min-w-0 break-words text-fg-3">{c.detail}</span>
            </div>
            <For each={c.hints}>{(h) => <div class="ml-11 break-words text-xs text-fg-3">→ {h}</div>}</For>
          </div>
        )}
      </For>
    </div>
  );
}

/** glci lint's verdict on the CI config as it is on disk. */
function Lint(p: { ws: Workspace; onClose: () => void }) {
  const [r, { refetch }] = createResource(() => getJSON<{ valid: boolean; lines: string[]; notes: string[] }>(`/api/ci/lint?${q(p.ws.name)}`));
  return (
    <div class="mb-3 rounded-xl border border-line bg-raised p-3 text-sm">
      <div class="mb-2 flex items-center gap-2">
        <span class="font-medium text-fg">glci lint</span>
        <Show when={r.loading}>
          <Spinner size={11} />
        </Show>
        <IconButton label="Validate again" class="ml-auto size-6" onClick={() => void refetch()}>
          <Refresh size={12} />
        </IconButton>
        <IconButton label="Close" class="size-6" onClick={p.onClose}>
          <X size={12} />
        </IconButton>
      </div>
      <Show when={r.error}>
        <div class="break-words text-danger">{(r.error as Error).message}</div>
      </Show>
      <Show when={!r.error && r.latest}>
        {(x) => (
          <>
            <div class={cls("flex items-start gap-2", x().valid ? "text-fg" : "text-danger")}>
              <span class="grid h-5 w-3.5 shrink-0 place-items-center">
                <JobMark status={x().valid ? "success" : "failed"} />
              </span>
              <span class="min-w-0 break-words">{x().lines[0] ?? (x().valid ? "The CI configuration is valid." : "The CI configuration is invalid.")}</span>
            </div>
            <Show when={x().lines.length > 1}>
              <pre class="ml-5.5 mt-1 whitespace-pre-wrap break-words font-mono text-xs text-fg-2">{x().lines.slice(1).map((l) => l.trimStart()).join("\n")}</pre>
            </Show>
            <For each={x().notes}>{(n) => <div class="ml-5.5 mt-1 break-words text-xs text-fg-3">glci is {n}</div>}</For>
          </>
        )}
      </Show>
    </div>
  );
}

/** The side panel's list of the local pipelines that ran in the workspace, newest first. */
export function LocalPipelines(p: { ws: Workspace }) {
  const list = createMemo(() => pipelinesOf(p.ws.name));
  // The hub sees the latest pipeline change; the list follows it.
  createEffect(on(() => [p.ws.ci?.latest?.id, p.ws.ci?.latest?.status], () => list().reload(), { defer: true }));
  const running = () => list().data()?.some((x) => live(x.status));
  createEffect(() => {
    if (!running()) return;
    const t = setInterval(() => list().reload(), 2000);
    onCleanup(() => clearInterval(t));
  });
  // Only a click spins the button; the polling while a pipeline runs stays quiet.
  const [looking, setLooking] = createSignal(false);
  createEffect(on(() => list().loading(), (l) => !l && setLooking(false), { defer: true }));
  const lookAgain = () => {
    setLooking(true);
    list().reload();
  };
  const [doctor, setDoctor] = createSignal(false);
  const [linting, setLinting] = createSignal(false);
  const [cleaning, setCleaning] = createSignal(false);
  const clean = () =>
    act({ type: "ci_clean", workspace: p.ws.name, keep: 0 }, { key: `ci_clean:${p.ws.name}` }).then((r) => {
      if (r.ok) setCleaning(false);
      list().reload();
    });
  const [doomed, setDoomed] = createSignal<number | null>(null);
  const remove = (id: number) =>
    act({ type: "ci_delete", workspace: p.ws.name, pipeline: id }, { key: `ci_delete:${p.ws.name}:${id}` }).then(() => {
      setDoomed(null);
      list().reload();
    });
  const open = () => {
    const r = route();
    return r.view === "workspace" && r.name === p.ws.name ? r.window : null;
  };
  return (
    <section class="flex min-h-0 flex-col p-3">
      <div class="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1">
        <Button size="sm" variant="primary" onClick={() => openRunForm(p.ws)} title="Choose the kind of pipeline and its variables, then run it locally">
          <Play size={12} /> Run pipeline
        </Button>
        <span class="ml-auto" />
        <Show when={list().data()?.length}>
          <Button size="sm" variant="ghost" onClick={() => setCleaning(!cleaning())} disabled={running()} title={running() ? "Wait until no pipeline runs" : "Delete all pipelines with their logs and artifacts"}>
            Clean up
          </Button>
        </Show>
        <Button size="sm" variant="ghost" onClick={() => setLinting(!linting())} title="Check that the .gitlab-ci.yml on disk is valid, with glci lint">
          Validate
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setDoctor(!doctor())} title="Check that glci and the container engine work">
          Check setup
        </Button>
        <IconButton label="Look again" class="size-7 shrink-0" onClick={lookAgain}>
          <Show when={looking()} fallback={<Refresh size={13} />}>
            <Spinner size={11} />
          </Show>
        </IconButton>
      </div>
      <Show when={linting()}>
        <Lint ws={p.ws} onClose={() => setLinting(false)} />
      </Show>
      <Show when={doctor()}>
        <Doctor ws={p.ws} onClose={() => setDoctor(false)} />
      </Show>
      <Show when={cleaning() && !running()}>
        <div class="mb-2 rounded-lg border border-line-strong bg-raised px-3 py-2 text-sm">
          <div class="mb-2 text-fg-2">Delete all {list().data()?.length} local pipelines of this repo, with their logs and artifacts?</div>
          <div class="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="danger" loading={isBusy(`ci_clean:${p.ws.name}`)} onClick={clean}>
              Delete all
            </Button>
            <Button size="sm" variant="ghost" class="ml-auto" onClick={() => setCleaning(false)}>
              Cancel
            </Button>
          </div>
        </div>
      </Show>
      <Switch>
        <Match when={notInstalled(list().error())}>
          <Missing />
        </Match>
        <Match when={list().error()}>
          <div class="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">{(list().error() as Error).message}</div>
        </Match>
      </Switch>
      <Show when={!list().data() && list().loading()}>
        <div class="flex flex-col gap-2">{[0, 1, 2].map(() => <div class="skeleton h-12" />)}</div>
      </Show>
      <Show when={list().data() && !list().data()!.length}>
        <div class="px-2 py-6 text-center text-sm text-fg-3">No local pipeline has run here yet. Run one to test the CI config before you push.</div>
      </Show>
      <For each={list().data()}>
        {(x) => (
          <div class="group relative">
          <button
            onClick={() => openDiff(pipelineTarget(p.ws, x.id), true)}
            onDblClick={() => openDiff(pipelineTarget(p.ws, x.id))}
            title="Show its jobs. Double-click keeps the tab open"
            class={cls("block w-full rounded-lg px-2 py-1.5 text-left transition-colors", open() === `diff:ci:${x.id}` ? "bg-hover ring-1 ring-inset ring-line-strong" : "hover:bg-hover/60", x.parent != null && "pl-6")}
          >
            <div class="flex items-center gap-2">
              <span class="grid w-3.5 shrink-0 place-items-center" title={x.status}>
                <JobMark status={x.status} />
              </span>
              <span class="shrink-0 font-medium tabular-nums text-fg">#{x.id}</span>
              <span class="min-w-0 flex-1 truncate text-base text-fg-2">{x.parent != null ? `↳ ${x.parent_job ?? "child"} of #${x.parent}` : contextLabel(x)}</span>
              <Show when={x.started}>
                <Ago ts={x.started!} class={cls("shrink-0 text-sm tabular-nums text-fg-3", !live(x.status) && "group-hover:invisible")} />
              </Show>
            </div>
            <div class="mt-0.5 flex min-w-0 items-center gap-2 pl-[1.375rem] text-sm text-fg-3">
              <Show when={x.ref}>
                <span class="inline-flex min-w-0 max-w-[50%] items-center gap-1">
                  <Branch size={11} class="shrink-0" />
                  <span class="truncate">{x.ref}</span>
                </span>
              </Show>
              <Show when={x.sha}>
                <span class="shrink-0 font-mono text-xs">{x.sha}</span>
              </Show>
              <Show when={x.simulate}>
                <span class="shrink-0">simulated</span>
              </Show>
              <span class="ml-auto shrink-0 tabular-nums">{live(x.status) && x.running_jobs != null ? `${x.running_jobs} running` : duration(x.duration)}</span>
            </div>
          </button>
            <Show when={!live(x.status)}>
              <IconButton label={`Delete #${x.id}`} class="absolute right-1 top-1 size-6 opacity-0 group-hover:opacity-100 focus:opacity-100" onClick={() => setDoomed(x.id)}>
                <Trash size={12} />
              </IconButton>
            </Show>
            <Show when={doomed() === x.id}>
              <div class="mx-2 mb-1.5 rounded-lg border border-line-strong bg-raised px-3 py-2 text-sm">
                <div class="mb-2 text-fg-2">Delete pipeline #{x.id} with its logs and artifacts?</div>
                <div class="flex items-center gap-2">
                  <Button size="sm" variant="danger" loading={isBusy(`ci_delete:${p.ws.name}:${x.id}`)} onClick={() => remove(x.id)}>
                    Delete
                  </Button>
                  <Button size="sm" variant="ghost" class="ml-auto" onClick={() => setDoomed(null)}>
                    Cancel
                  </Button>
                </div>
              </div>
            </Show>
          </div>
        )}
      </For>
    </section>
  );
}

/** Put the job's failure in the workspace's agent's reply box, or in a new agent's prompt. */
function askAgent(ws: Workspace, text: string) {
  const a = state.agents.find((x) => x.workspace === ws.name && x.window && x.status !== "ended" && x.status !== "stale");
  if (a) {
    setDraft({ agent: a.key, text });
    go(agentRoute(a));
  } else setComposer({ path: ws.path, prompt: text });
}

const failurePrompt = (p: CiPipeline, j: CiJob) =>
  `Job ${j.name} (stage ${j.stage}) failed in local pipeline #${p.id} (${contextLabel(p)}), run with glci. ` +
  `Read its log with \`glci log ${p.id} ${j.name}\`, find the cause and fix it. Then check the fix with \`glci run ${j.name}\`${p.context ? ` --context ${p.context}` : ""}. `;

function Artifacts(p: { ws: string; id: number; job: string }) {
  const [r] = createResource(() => [p.id, p.job] as const, ([id, job]) => getJSON<{ files: string }>(`/api/ci/artifacts?${q(p.ws, { id, job })}`));
  return (
    <div class="border-b border-line bg-raised px-4 py-2 text-sm">
      <Switch>
        <Match when={r.loading}>
          <span class="flex items-center gap-2 text-fg-3">
            <Spinner size={11} /> Reading the artifacts…
          </span>
        </Match>
        <Match when={r.error}>
          <span class="text-fg-3">{(r.error as Error).message}</span>
        </Match>
        <Match when={r()}>
          <div class="flex items-start gap-3">
            <pre class="max-h-48 min-w-0 flex-1 overflow-auto whitespace-pre font-mono text-xs text-fg-2">{r()!.files.trim() || "No files."}</pre>
            <a href={`/api/ci/artifacts/download?${q(p.ws, { id: p.id, job: p.job })}`} class="inline-flex shrink-0 items-center gap-1 text-accent hover:underline">
              <Download size={12} /> Download .zip
            </a>
          </div>
        </Match>
      </Switch>
    </div>
  );
}

/** A local pipeline in a tab of its workspace: its stages and jobs, and the log of the job you pick. */
export function PipelinePane(p: { target: DiffTarget; onClose: () => void }) {
  const ws = () => state.workspaces.find((w) => w.name === p.target.workspace);
  const id = () => p.target.pipeline!;
  const [tick, setTick] = createSignal(0);
  const [r, { refetch }] = createResource(
    () => [p.target.workspace, id(), tick()] as const,
    async ([w, pid]) => ({ pid, ...(await getJSON<CiPipeline & { jobs: CiJob[]; file: string | null }>(`/api/ci/pipeline?${q(w, { id: pid })}`)) }),
  );
  const pipe = () => (r.latest?.pid === id() ? r.latest : undefined);
  createEffect(() => {
    if (!pipe() || !live(pipe()!.status)) return;
    const t = setInterval(() => setTick((n) => n + 1), 2000);
    onCleanup(() => clearInterval(t));
  });
  const [picked, setPicked] = createSignal<string | null>(null);
  createEffect(on(id, () => setPicked(null)));
  const job = () => pipe()?.jobs.find((j) => j.name === picked());
  const [showArtifacts, setShowArtifacts] = createSignal(false);
  createEffect(on(picked, () => setShowArtifacts(false)));

  const busy = (what: string, job?: string) => `ci-${what}:${p.target.workspace}:${id()}:${job ?? ""}`;
  const after = (r: { ok: boolean; pipeline?: number | null }) => {
    pipelinesOf(p.target.workspace).reload();
    if (r.ok && r.pipeline && r.pipeline !== id() && ws()) openDiff(pipelineTarget(ws()!, r.pipeline));
    else void refetch();
  };
  const stop = (job?: string) => act({ type: "ci_stop", workspace: p.target.workspace, pipeline: id(), job }, { key: busy("stop", job) }).then(after);
  const retry = (job?: string) => act({ type: "ci_retry", workspace: p.target.workspace, pipeline: id(), job }, { key: busy("retry", job) }).then(after);

  const jobActions = (j: CiJob) => (
    <>
      <button class={pillButton} disabled={isBusy(busy("retry", j.name))} onClick={() => retry(j.name)}>
        <Refresh size={11} /> Retry
      </button>
      <button class={pillButton} onClick={() => ws() && askAgent(ws()!, failurePrompt(pipe()!, j))} title={`Ask ${agentLabel()} in this workspace about the failure`}>
        <Juggle size={11} /> Ask {agentLabel()}
      </button>
    </>
  );

  return (
    <div class="flex h-full min-h-0 flex-col bg-bg">
      <header class="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-5 py-2.5">
        <Pipeline size={16} class="shrink-0 text-fg-3" />
        <div class="min-w-0 flex-1">
          <h2 class="flex items-center gap-2 truncate text-base font-medium text-fg">
            Local pipeline #{id()}
            <Show when={pipe()}>{(x) => <Badge tone={x().status === "success" ? "add" : x().status === "failed" ? "danger" : x().status === "canceled" ? "neutral" : "waiting"}>{x().status}</Badge>}</Show>
            <Show when={r.loading}>
              <Spinner size={11} />
            </Show>
          </h2>
          <Show when={pipe()}>
            {(x) => (
              <div class="flex flex-wrap items-center gap-x-2 text-sm text-fg-3">
                <span>{x().parent != null ? `Child of #${x().parent} (${x().parent_job ?? "trigger"})` : contextLabel(x())}</span>
                <Show when={x().ref}>
                  <span class="inline-flex items-center gap-1">
                    · <Branch size={11} /> {x().ref}
                  </span>
                </Show>
                <Show when={x().sha}>
                  <span class="font-mono text-xs">· {x().sha}</span>
                </Show>
                <Show when={x().simulate}>
                  <span>· simulated</span>
                </Show>
                <Show when={x().started}>
                  <span>
                    · started <Ago ts={x().started!} suffix />
                  </span>
                </Show>
              </div>
            )}
          </Show>
        </div>
        <Show when={pipe()}>
          {(x) => (
            <>
              <Show when={live(x().status)}>
                <Button size="sm" variant="ghost" loading={isBusy(busy("stop"))} onClick={() => stop()}>
                  <Stop size={12} /> Stop
                </Button>
              </Show>
              <Show when={x().status === "failed" || x().status === "canceled"}>
                <Button size="sm" loading={isBusy(busy("retry"))} onClick={() => retry()} title="Run the failed jobs again in a new pipeline, with the artifacts of this one">
                  <Refresh size={12} /> Retry failed
                </Button>
              </Show>
              <Show when={ws() && x().parent == null}>
                <Button size="sm" variant="ghost" onClick={() => openRunForm(ws()!, optionsOf(x()))} title="Open the run form with this pipeline's kind">
                  <Play size={12} /> Run again
                </Button>
              </Show>
            </>
          )}
        </Show>
        <IconButton label="Close (Esc)" onClick={p.onClose}>
          <X size={16} />
        </IconButton>
      </header>
      <div class="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <Switch>
          <Match when={r.error && !pipe()}>
            <div class="text-base text-danger">Could not read the pipeline: {(r.error as Error).message}</div>
          </Match>
          <Match when={!pipe()}>
            <div class="flex items-center gap-2 text-fg-3">
              <Spinner size={14} /> Reading the pipeline…
            </div>
          </Match>
          <Match when={pipe()}>
            {(x) => (
              <>
                <Show when={x().errors?.length}>
                  <div class="mb-3 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
                    <For each={x().errors!}>{(e) => <div>{e}</div>}</For>
                  </div>
                </Show>
                <Show when={x().jobs.length} fallback={<div class="text-fg-3">This pipeline has no jobs{live(x().status) ? " yet" : ""}.</div>}>
                  <Summary status={x().status} jobs={x().jobs} duration={x().duration} onPick={(j) => setPicked(j.name)} />
                  <Stages jobs={x().jobs} selected={job()?.id ?? null} onPick={(j) => setPicked(picked() === j.name ? null : j.name)} actions={(j) => jobActions(j as CiJob)} />
                </Show>
                <Show when={job()}>
                  {(j) => (
                    <JobLog
                      job={j()}
                      url={`/api/ci/log?${q(p.target.workspace, { id: id(), job: j().name })}`}
                      every={1500}
                      truncated={`Only the end of the log shows here. glci log ${id()} ${j().name} prints all of it.`}
                      onClose={() => setPicked(null)}
                      actions={
                        <>
                          <Show when={j().status === "failed" || j().status === "warning"}>
                            <Button size="sm" variant="ghost" onClick={() => ws() && askAgent(ws()!, failurePrompt(x(), j()))} title={`Ask ${agentLabel()} in this workspace about the failure`}>
                              <Juggle size={13} /> Ask {agentLabel()}
                            </Button>
                          </Show>
                          <Show when={j().status === "running"}>
                            <Button size="sm" variant="ghost" loading={isBusy(busy("stop", j().name))} onClick={() => stop(j().name)}>
                              <Stop size={12} /> Stop
                            </Button>
                          </Show>
                          <Show when={!live(j().status) && j().status !== "manual" && j().status !== "skipped"}>
                            <Button size="sm" variant="ghost" onClick={() => setShowArtifacts(!showArtifacts())} title="The files the job kept as artifacts">
                              <Download size={12} /> Artifacts
                            </Button>
                            <Button size="sm" loading={isBusy(busy("retry", j().name))} onClick={() => retry(j().name)}>
                              <Refresh size={12} /> Retry
                            </Button>
                          </Show>
                        </>
                      }
                    />
                  )}
                </Show>
                <Show when={job() && showArtifacts()}>
                  <div class="mt-2 overflow-hidden rounded-xl border border-line">
                    <Artifacts ws={p.target.workspace} id={id()} job={job()!.name} />
                  </div>
                </Show>
              </>
            )}
          </Match>
        </Switch>
      </div>
    </div>
  );
}

type Kind = "push" | "branch" | "merge_request" | "tag" | "env" | "preset";
type Presets = {
  pipelines: { name: string; context: string | null; description: string | null }[];
  contexts: { name: string; context: string | null; description: string | null }[];
  branches: [string, string, string, string | null][];
  current: string | null;
  installed: boolean;
  /** The runner profile's variables, which every run gets. */
  runner: { key: string; file: boolean }[];
};

function kindOf(o: CiOptions, contexts: string[]): [Kind, string] {
  const c = o.context ?? "";
  if (c === "merge_request" || (!c && (o.mr_source || o.mr_target))) return ["merge_request", ""];
  const [k, v] = c.split("=", 2);
  if (v != null && (k === "branch" || k === "tag" || k === "env")) return [k, v];
  if (c && contexts.includes(c)) return ["preset", c];
  return ["push", ""];
}

const KINDS: [Kind, string, string][] = [
  ["push", "Push", "The pipeline that pushing HEAD would make"],
  ["branch", "Branch", "A push to a branch you name"],
  ["merge_request", "Merge request", "A merge request pipeline"],
  ["tag", "Tag", "A tag pipeline"],
  ["env", "Environment", "A push pipeline with CI_ENVIRONMENT_NAME set"],
  ["preset", "Context preset", "A [contexts] entry of .glciconfig.toml"],
];

function Pairs(p: { title: string; hint: string; rows: [string, string][]; set: (rows: [string, string][]) => void; keyHint: string }) {
  const input = "h-8 min-w-0 rounded-lg border border-line-strong bg-raised px-2 text-sm outline-none focus:border-accent/60";
  let list!: HTMLDivElement;
  const edit = (i: number, col: 0 | 1, v: string) => p.set(p.rows.map((r, j) => (j === i ? (col ? [r[0], v] : [v, r[1]]) : r)));
  const add = () => {
    p.set([...p.rows, ["", ""]]);
    [...list.querySelectorAll<HTMLInputElement>("input[data-key]")].at(-1)?.focus();
  };
  return (
    <div>
      <SectionTitle class="mb-1">{p.title}</SectionTitle>
      <div class="mb-1.5 text-sm text-fg-3">{p.hint}</div>
      <div ref={list} class="flex flex-col gap-1.5">
        {/* Index, not For: For would remake an edited row's inputs on each key and lose the focus. */}
        <Index each={p.rows}>
          {(row, i) => (
            <div class="flex items-center gap-1.5">
              <input data-key class={cls(input, "w-2/5 font-mono")} placeholder={p.keyHint} value={row()[0]} onInput={(e) => edit(i, 0, e.currentTarget.value)} />
              <input class={cls(input, "flex-1 font-mono")} placeholder="Value" value={row()[1]} onInput={(e) => edit(i, 1, e.currentTarget.value)} />
              <IconButton label="Remove" class="size-7 shrink-0" onClick={() => p.set(p.rows.filter((_, j) => j !== i))}>
                <X size={12} />
              </IconButton>
            </div>
          )}
        </Index>
        <button class="inline-flex w-max items-center gap-1 text-sm text-accent hover:underline" onClick={add}>
          <Plus size={12} /> Add
        </button>
      </div>
    </div>
  );
}

/** The form that starts a local pipeline, as GitLab's Run pipeline page, with the jobs it would have. */
export function RunPane(p: { target: DiffTarget; onClose: () => void }) {
  const ws = () => state.workspaces.find((w) => w.name === p.target.workspace);
  const [presets] = createResource(() => p.target.workspace, (w) => getJSON<Presets>(`/api/ci/presets?${q(w)}`));
  const draft = drafts()[p.target.workspace] ?? {};
  setDrafts(({ [p.target.workspace]: _, ...rest }) => rest);

  const [kind, setKind] = createSignal<Kind>("push");
  const [name, setName] = createSignal("");
  const [source, setSource] = createSignal(draft.mr_source ?? "");
  const [targetBranch, setTarget] = createSignal(draft.mr_target ?? "");
  const [preset, setPreset] = createSignal(draft.preset ?? "");
  const [env, setEnv] = createSignal<VarRow[]>([]);
  const [inputs, setInputs] = createSignal<[string, string][]>([]);
  const [committed, setCommitted] = createSignal(false);
  const [manualAll, setManualAll] = createSignal(false);
  const [simulate, setSimulate] = createSignal(false);
  const [only, setOnly] = createSignal<string[]>([]);
  // The draft's context is known once the presets are, since a context may name one.
  createEffect(
    on(
      () => presets.latest,
      (ps) => {
        if (!ps) return;
        const [k, v] = kindOf(draft, ps.contexts.map((c) => c.name));
        setKind(k);
        setName(v);
      },
    ),
  );

  const local = () => (presets.latest?.branches ?? []).filter((b) => b[0] === "local").map((b) => b[1]);
  const current = () => presets.latest?.current?.replace(/^refs\/heads\//, "") ?? null;

  const options = createMemo<CiOptions>(() => {
    const k = kind();
    const n = name().trim();
    const context = k === "merge_request" ? "merge_request" : k === "push" || !n ? null : k === "preset" ? n : `${k}=${n}`;
    return {
      context,
      mr_source: k === "merge_request" ? source().trim() || null : null,
      mr_target: k === "merge_request" ? targetBranch().trim() || null : null,
      preset: preset() || null,
      env: env()
        .filter((v) => !v.file && v.key.trim())
        .map((v): [string, string] => [v.key, v.value]),
      files: env()
        .filter((v) => v.file && v.key.trim())
        .map((v): [string, string] => [v.key, v.value]),
      inputs: inputs().filter(([key]) => key.trim()),
      committed: committed(),
      manual_all: manualAll(),
      simulate: simulate(),
    };
  });
  const needsName = () => (kind() === "tag" || kind() === "env" || kind() === "preset") && !name().trim();

  // The preview waits until you stop typing.
  const [planned, setPlanned] = createSignal<CiOptions | null>(null);
  createEffect(
    on(options, (o) => {
      if (needsName()) return setPlanned(null);
      const t = setTimeout(() => setPlanned(o), 400);
      onCleanup(() => clearTimeout(t));
    }),
  );
  const [preview] = createResource(planned, async (o) => {
    const r = await fetch("/api/ci/preview", {
      method: "POST",
      headers: { "content-type": "application/json", "x-jugglr": "1" },
      body: JSON.stringify({ workspace: p.target.workspace, ...o }),
    });
    const body = await r.json();
    if (!r.ok) throw new Error(body.error ?? `${r.status}`);
    return body as { jobs: { name: string; stage: string; when: string; allow_failure: boolean; needs?: string[] }[]; assumed: string | null };
  });
  const byStage = createMemo(() => {
    const out: [string, NonNullable<typeof preview.latest>["jobs"]][] = [];
    for (const j of preview.latest?.jobs ?? []) {
      const s = out.find(([n]) => n === j.stage);
      if (s) s[1].push(j);
      else out.push([j.stage, [j]]);
    }
    return out;
  });
  createEffect(on(() => preview.latest, (pv) => pv && setOnly((o) => o.filter((n) => pv.jobs.some((j) => j.name === n)))));
  const toggle = (n: string) => setOnly((o) => (o.includes(n) ? o.filter((x) => x !== n) : [...o, n]));

  const key = () => `ci-run:${p.target.workspace}`;
  const run = async () => {
    const w = ws();
    if (!w) return;
    const r = await act({ type: "ci_run", workspace: w.name, options: { ...options(), jobs: only() } }, { key: key() });
    if (!r.ok || !r.pipeline) return;
    pipelinesOf(w.name).reload();
    p.onClose();
    openDiff(pipelineTarget(w, r.pipeline));
  };

  const field = "h-8 w-full min-w-0 rounded-lg border border-line-strong bg-raised px-2 text-sm outline-none focus:border-accent/60";
  const check = (label: string, title: string, value: () => boolean, set: (v: boolean) => void) => (
    <label class="flex cursor-pointer items-start gap-2 text-sm text-fg-2" title={title}>
      <input type="checkbox" class="mt-0.5 accent-[var(--color-accent)]" checked={value()} onChange={(e) => set(e.currentTarget.checked)} />
      {label}
    </label>
  );
  return (
    <div class="flex h-full min-h-0 flex-col bg-bg">
      <header class="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-5 py-2.5">
        <Pipeline size={16} class="shrink-0 text-fg-3" />
        <div class="min-w-0 flex-1">
          <h2 class="text-base font-medium text-fg">Run a local pipeline</h2>
          <div class="text-sm text-fg-3">In {p.target.workspace}, with glci. Nothing is pushed.</div>
        </div>
        <Button variant="primary" size="sm" loading={isBusy(key())} disabled={needsName() || presets.latest?.installed === false} onClick={() => void run()}>
          <Play size={12} /> Run pipeline
        </Button>
        <IconButton label="Close (Esc)" onClick={p.onClose}>
          <X size={16} />
        </IconButton>
      </header>
      <div class="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <Show when={presets.latest?.installed === false}>
          <div class="mb-4">
            <Missing />
          </div>
        </Show>
        <div class="flex flex-col gap-8">
          <div class="flex max-w-xl flex-col gap-5">
            <div>
              <SectionTitle class="mb-1.5">Pipeline</SectionTitle>
              <div class="flex flex-wrap gap-1">
                <For each={KINDS.filter(([k]) => k !== "preset" || presets.latest?.contexts.length)}>
                  {([k, label, title]) => (
                    <button
                      class={cls("rounded-lg border px-2.5 py-1 text-sm transition-colors", kind() === k ? "border-accent bg-accent/10 text-fg" : "border-line-strong text-fg-2 hover:bg-hover")}
                      title={title}
                      onClick={() => {
                        setKind(k);
                        setName(k === "branch" ? (current() ?? "") : "");
                      }}
                    >
                      {label}
                    </button>
                  )}
                </For>
              </div>
            </div>
            <Switch>
              <Match when={kind() === "push"}>
                <div class="text-sm text-fg-3">{preview.latest?.assumed ? `glci is ${preview.latest.assumed}.` : "The context of the checked-out branch or tag."}</div>
              </Match>
              <Match when={kind() === "branch"}>
                <label class="flex flex-col gap-1 text-sm text-fg-2">
                  Branch
                  <input class={field} list="ci-branches" value={name()} onInput={(e) => setName(e.currentTarget.value)} placeholder={current() ?? "main"} />
                </label>
              </Match>
              <Match when={kind() === "merge_request"}>
                <div class="grid grid-cols-2 gap-2">
                  <label class="flex flex-col gap-1 text-sm text-fg-2">
                    Source branch
                    <input class={field} list="ci-branches" value={source()} onInput={(e) => setSource(e.currentTarget.value)} placeholder={current() ?? "checked out"} />
                  </label>
                  <label class="flex flex-col gap-1 text-sm text-fg-2">
                    Target branch
                    <input class={field} list="ci-branches" value={targetBranch()} onInput={(e) => setTarget(e.currentTarget.value)} placeholder="default branch" />
                  </label>
                </div>
              </Match>
              <Match when={kind() === "tag"}>
                <label class="flex flex-col gap-1 text-sm text-fg-2">
                  Tag
                  <input class={field} value={name()} onInput={(e) => setName(e.currentTarget.value)} placeholder="v1.2.3" />
                </label>
              </Match>
              <Match when={kind() === "env"}>
                <label class="flex flex-col gap-1 text-sm text-fg-2">
                  Environment
                  <input class={field} value={name()} onInput={(e) => setName(e.currentTarget.value)} placeholder="production" />
                </label>
              </Match>
              <Match when={kind() === "preset"}>
                <label class="flex flex-col gap-1 text-sm text-fg-2">
                  Context preset
                  <select class={field} value={name()} onChange={(e) => setName(e.currentTarget.value)}>
                    <option value="">Choose one</option>
                    <For each={presets.latest?.contexts}>{(c) => <option value={c.name}>{c.name}{c.context ? ` (${c.context})` : ""}</option>}</For>
                  </select>
                </label>
              </Match>
            </Switch>
            <datalist id="ci-branches">
              <For each={local()}>{(b) => <option value={b} />}</For>
            </datalist>
            <Show when={presets.latest?.pipelines.length}>
              <label class="flex flex-col gap-1 text-sm text-fg-2">
                Pipeline preset
                <select class={field} value={preset()} onChange={(e) => setPreset(e.currentTarget.value)}>
                  <option value="">None</option>
                  <For each={presets.latest!.pipelines}>{(x) => <option value={x.name}>{x.name}{x.description ? ` — ${x.description}` : ""}</option>}</For>
                </select>
              </label>
            </Show>
            <div>
              <SectionTitle class="mb-1">Variables</SectionTitle>
              <div class="mb-1.5 text-sm text-fg-3">
                Set or override CI/CD variables for this run. They are not saved. A File variable holds the path of a file with the content.
                <Show when={presets.latest?.runner.length}>
                  {" "}The runner profile in Settings adds {presets.latest!.runner.map((r) => r.key).join(", ")}.
                </Show>
              </div>
              <VariableRows rows={env()} set={setEnv} />
            </div>
            <Pairs title="Inputs" hint="Values for the spec: inputs of the CI config." keyHint="name" rows={inputs()} set={setInputs} />
            <div class="flex flex-col gap-2">
              {check("Include uncommitted changes", "Run the working tree as it is. Off runs the last commit only.", () => !committed(), (v) => setCommitted(!v))}
              {check("Run manual jobs", "Start the when: manual jobs too, without a click", manualAll, setManualAll)}
              {check("Simulate", "Echo the commands and make dummy artifacts instead of running the jobs", simulate, setSimulate)}
            </div>
          </div>
          <div class="min-w-0">
            <SectionTitle class="mb-1.5 flex items-center gap-2">
              Jobs in this pipeline
              <Show when={preview.loading}>
                <Spinner size={11} />
              </Show>
            </SectionTitle>
            <div class="mb-2 text-sm text-fg-3">{only().length ? `Runs ${only().join(", ")} and the jobs they need.` : "Runs every job. Click jobs to run only those."}</div>
            <Switch>
              <Match when={needsName()}>
                <div class="text-sm text-fg-3">Name the {kind() === "preset" ? "preset" : kind()} to see the jobs.</div>
              </Match>
              <Match when={preview.error}>
                <pre class="whitespace-pre-wrap break-words rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 font-mono text-xs text-danger">{(preview.error as Error).message}</pre>
              </Match>
              <Match when={preview.latest && !preview.latest.jobs.length}>
                <div class="rounded-lg border border-dashed border-line px-3 py-4 text-center text-sm text-fg-3">No jobs: the workflow rules make no pipeline for this.</div>
              </Match>
              <Match when={preview.latest}>
                <div class="overflow-x-auto pb-2">
                  <div class="flex w-max items-start gap-4">
                    <For each={byStage()}>
                      {([stage, jobs]) => (
                        <div class="w-48 shrink-0">
                          <div class="mb-1.5 px-1 text-xs font-medium text-fg-2">{stage}</div>
                          <div class="flex flex-col gap-1.5">
                            <For each={jobs}>
                              {(j) => (
                                <button
                                  class={cls(
                                    "rounded-lg border px-2 py-1.5 text-left text-sm transition-colors",
                                    only().includes(j.name) ? "border-accent bg-accent/10" : "border-line bg-panel hover:bg-hover",
                                    only().length > 0 && !only().includes(j.name) && "opacity-60",
                                  )}
                                  onClick={() => toggle(j.name)}
                                  title={j.needs?.length ? `Needs ${j.needs.join(", ")}` : undefined}
                                >
                                  <div class="truncate text-fg">{j.name}</div>
                                  <Show when={j.when !== "on_success" || j.allow_failure}>
                                    <div class="text-xs text-fg-3">{[j.when !== "on_success" && j.when, j.allow_failure && "may fail"].filter(Boolean).join(" · ")}</div>
                                  </Show>
                                </button>
                              )}
                            </For>
                          </div>
                        </div>
                      )}
                    </For>
                  </div>
                </div>
              </Match>
            </Switch>
          </div>
        </div>
      </div>
    </div>
  );
}

