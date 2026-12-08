import { For, Show } from "solid-js";
import type { DevServer, Workspace } from "../api";
import { forwardOff, toggleForward } from "../settings";
import { go, state, toast, writeClipboard } from "../store";
import { cls } from "../util";
import { Copy, External, Globe, Workspaces } from "./icons";
import { Empty, IconButton } from "./ui";

/** The browser runs on the hub's machine, so a server that listens on loopback only is reachable. */
const sameMachine = () => ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
// The desktop app over ssh: the page runs on another computer, which reaches a server through the app's forward.
const client = typeof window !== "undefined" ? window.__JUGGLR_CLIENT__ : undefined;

type Reach = { url: string | null; local?: number; why?: string };
function reach(s: DevServer): Reach {
  if (client) {
    if (forwardOff(s.port)) return { url: null, why: "Not forwarded" };
    const local = state.forwards[client]?.[String(s.port)];
    return local ? { url: `http://localhost:${local}`, local } : { url: null, why: "Forwarding…" };
  }
  if (!s.local || sameMachine()) return { url: `http://${location.hostname}:${s.port}` };
  return { url: null, why: "localhost only" };
}

function ServerRow(p: { server: DevServer; dir?: string }) {
  const s = p.server;
  const r = () => reach(s);
  const copySsh = () => {
    const cmd = `ssh -N -L ${s.port}:localhost:${s.port} ${state.hostname || "<host>"}`;
    writeClipboard(cmd).then(
      () => toast(`Copied: ${cmd}`),
      () => toast("Could not copy", true),
    );
  };
  return (
    <li class={cls("group flex items-center gap-1 rounded-md pr-1", r().url && "hover:bg-hover")}>
      <a
        href={r().url ?? undefined}
        target="_blank"
        rel="noopener"
        class="flex min-w-0 flex-1 items-center gap-2.5 px-2 py-1.5"
        title={r().url ? `Open ${r().url}` : client ? "Forward the port to open it here" : "Listens on localhost only, so a browser on another machine cannot reach it"}
      >
        <Globe size={14} class={cls("shrink-0", r().local ? "text-add" : "text-idle")} />
        <span class="font-mono text-sm text-fg">:{s.port}</span>
        <Show when={r().local && r().local !== s.port}>
          <span class="font-mono text-xs text-fg-3" title={`Port ${s.port} is taken on this computer`}>
            → :{r().local}
          </span>
        </Show>
        <span class="min-w-0 flex-1 truncate text-sm text-fg-3">
          {s.name} · {s.pid}
          <Show when={p.dir}> · {p.dir}</Show>
        </span>
        <Show when={r().url} fallback={<span class="shrink-0 text-xs text-fg-3">{r().why}</span>}>
          <External size={13} class="shrink-0 text-fg-3 opacity-0 group-hover:opacity-100" />
        </Show>
      </a>
      <Show
        when={client}
        fallback={
          <IconButton label="Copy an ssh command that forwards this port" class="opacity-0 group-hover:opacity-100 focus:opacity-100" onClick={copySsh}>
            <Copy size={12} />
          </IconButton>
        }
      >
        <button
          type="button"
          class="shrink-0 rounded px-1.5 py-0.5 text-xs text-fg-3 hover:bg-hover hover:text-fg"
          title={forwardOff(s.port) ? "Forward this port to this computer" : "Stop forwarding this port"}
          onClick={() => toggleForward(s.port)}
        >
          {forwardOff(s.port) ? "Forward" : "Stop"}
        </button>
      </Show>
    </li>
  );
}

/** The ports that processes in the workspace listen on, such as a dev server started in one of its terminals. */
export function ServersPanel(p: { ws: Workspace }) {
  return (
    <Show
      when={p.ws.servers.length}
      fallback={
        <Empty icon={<Globe size={22} />} title="No dev servers" class="p-6">
          A server started in this workspace shows here, with a link to open it.
        </Empty>
      }
    >
      <ul class="flex flex-col p-2">
        <For each={p.ws.servers}>{(s) => <ServerRow server={s} />}</For>
      </ul>
    </Show>
  );
}

/** Every dev server, by the workspace it runs in. */
export function ServersView() {
  const groups = () => {
    const by = new Map<string | null, typeof state.servers>();
    for (const s of state.servers) by.set(s.workspace, [...(by.get(s.workspace) ?? []), s]);
    // Workspaces first, by name; servers outside any workspace last.
    return [...by.entries()].sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b)));
  };
  return (
    <div class="mx-auto w-full max-w-4xl px-4 pb-24 pt-6 sm:px-8">
      <header class="mb-6">
        <h1 class="text-xl font-semibold tracking-[-0.02em] text-fg">Dev servers</h1>
        <p class="mt-0.5 text-fg-2">
          The ports your processes listen on, by the workspace they run in.
          <Show when={client}> The desktop app forwards each one to this computer.</Show>
        </p>
      </header>
      <Show when={state.servers.length} fallback={<Empty icon={<Globe size={22} />} title="No dev servers" class="mt-16">A server you start shows here, with a link to open it.</Empty>}>
        <div class="flex flex-col gap-4">
          <For each={groups()}>
            {([name, list]) => (
              <section class="rounded-xl border border-line bg-panel p-2">
                <Show
                  when={name}
                  fallback={<div class="px-2 py-1.5 text-sm font-medium text-fg-3">Outside any workspace</div>}
                >
                  {(n) => (
                    <button type="button" class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-base font-medium text-fg hover:bg-hover" onClick={() => go({ view: "workspace", name: n(), window: null })}>
                      <Workspaces size={14} class="text-fg-3" />
                      {n()}
                    </button>
                  )}
                </Show>
                <ul class="flex flex-col">
                  <For each={list}>{(s) => <ServerRow server={s} dir={name ? undefined : s.dir} />}</For>
                </ul>
              </section>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}
