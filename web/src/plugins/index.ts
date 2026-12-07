import type { PluginState, Workspace } from "../api";
import { pluginOn, type PLUGIN_IDS } from "../settings";
import { state } from "../store";
import { github } from "./github";
import { gitlab } from "./gitlab";
import { glci } from "./glci";
import type { Plugin } from "./types";

/** The plugins built into the app. A new one is one line here, and one in PLUGIN_IDS and the hub's plugins.rs. */
export const PLUGINS: Plugin[] = [gitlab, github, glci];

export const isOn = (p: Plugin) => pluginOn(p.id as (typeof PLUGIN_IDS)[number]);
export const toolOf = (p: Plugin): PluginState | undefined => state.plugins?.[p.id];
/** On, and its tool is there. */
export const active = () => PLUGINS.filter((p) => isOn(p) && toolOf(p)?.found);
export const problemsOf = (p: Plugin): string[] => {
  if (!isOn(p)) return [];
  const t = toolOf(p);
  if (t?.checked && !t.found) return [`${t.tool} is not installed`];
  return p.problems?.() ?? [];
};
/** Off, but its tool is installed: the user may want it. */
export const suggested = () => PLUGINS.filter((p) => !isOn(p) && toolOf(p)?.found);
export const troubled = () => PLUGINS.filter((p) => problemsOf(p).length);

export const railItems = () => active().flatMap((p) => p.rail ?? []);
export const panelItems = () => active().flatMap((p) => p.panels ?? []);
export const pipelineSources = (ws: Workspace) => active().flatMap((p) => p.pipelines ?? []).filter((s) => s.available(ws));
export const tabView = (kind: string | undefined) => active().flatMap((p) => p.tabs ?? []).find((t) => t.kind === kind);
/** The plugin a panel tab, pipeline source, rail item or tab kind comes from. */
export const pluginOf = (id: string | undefined) =>
  PLUGINS.find((p) => [...(p.rail ?? []), ...(p.panels ?? []), ...(p.pipelines ?? [])].some((x) => x.id === id) || p.tabs?.some((t) => t.kind === id));
/** A name for a part of a plugin, so an error says where it came from. */
export const fromPlugin = (id: string | undefined, what: string) => ((p) => (p ? `${p.name} plugin: ${what}` : what))(pluginOf(id));

/** The worst latest pipeline status of the workspace's sources, so a failure anywhere shows. */
export function pipelineStatus(ws: Workspace): string | null {
  const all = pipelineSources(ws).map((s) => s.status(ws)).filter((s): s is string => !!s);
  for (const s of ["failed", "running", "pending", "success"]) if (all.includes(s)) return s;
  return all[0] ?? null;
}
