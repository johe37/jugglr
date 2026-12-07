import { For, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { PLUGINS, active, isOn, problemsOf, toolOf } from "../plugins";
import type { Plugin } from "../plugins/types";
import { togglePluginOn, type PLUGIN_IDS } from "../settings";
import { cls } from "../util";
import { Badge, Guard, Toggle } from "./ui";

/** The parts of the app not every user has. Each needs a tool on the hub's machine, and is off until turned on. */
export function Plugins() {
  return (
    <div class="mx-auto w-full max-w-3xl px-4 pb-24 pt-6 sm:px-8">
      <header class="mb-6">
        <h1 class="text-xl font-semibold tracking-[-0.02em] text-fg">Plugins</h1>
        <p class="mt-0.5 text-fg-2">Parts of jugglr for the tools you use. A plugin that is off makes no calls and shows nothing.</p>
      </header>
      <div class="flex flex-col gap-4">
        <For each={PLUGINS}>{(p) => <PluginCard plugin={p} />}</For>
      </div>
    </div>
  );
}

function PluginCard(p: { plugin: Plugin }) {
  const x = p.plugin;
  const tool = () => toolOf(x);
  const on = () => isOn(x);
  const problems = () => problemsOf(x);
  const status = () => {
    const t = tool();
    if (!t?.checked) return { text: `Looking for ${t?.tool ?? "its tool"}…`, tone: "neutral" as const };
    if (!t.found) return { text: `${t.tool} is not installed`, tone: on() ? ("danger" as const) : ("neutral" as const) };
    return { text: t.version ?? `${t.tool} found`, tone: "add" as const };
  };
  return (
    <section class={cls("rounded-xl border bg-panel p-4 sm:p-5", problems().length ? "border-danger/40" : "border-line")}>
      <header class="flex items-start gap-3">
        <span class={cls("grid size-9 shrink-0 place-items-center rounded-lg", on() ? "bg-accent-soft text-accent" : "bg-hover text-fg-3")}>
          <Dynamic component={x.icon} size={18} />
        </span>
        <div class="min-w-0 flex-1">
          <h2 class="text-md font-semibold text-fg">{x.name}</h2>
          <p class="mt-0.5 text-sm text-fg-3">{x.description}</p>
          <div class="mt-2 flex flex-wrap items-center gap-2 text-sm">
            <span class="text-fg-3">Needs</span>
            <code class="rounded bg-hover px-1.5 font-mono text-xs text-fg-2">{tool()?.tool}</code>
            <Badge tone={status().tone}>{status().text}</Badge>
          </div>
          <Show when={!on() && tool()?.found}>
            <p class="mt-2 text-sm text-fg-2">{tool()!.tool} is installed. Turn the plugin on to use it.</p>
          </Show>
        </div>
        <Toggle label={`${x.name} plugin`} on={on()} onChange={() => togglePluginOn(x.id as (typeof PLUGIN_IDS)[number])} />
      </header>
      <Show when={problems().length}>
        <ul class="mt-4 flex flex-col gap-1.5">
          <For each={problems()}>{(e) => <li class="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">{e}</li>}</For>
        </ul>
      </Show>
      <Show when={x.settings && active().includes(x) && x.settings} keyed>
        {(view) => (
          <div class="mt-4 border-t border-line pt-4">
            <Guard what={`${x.name} settings`}>
              <Dynamic component={view} />
            </Guard>
          </div>
        )}
      </Show>
    </section>
  );
}
