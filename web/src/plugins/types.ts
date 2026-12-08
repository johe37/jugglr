import type { Component, JSX } from "solid-js";
import type { Workspace } from "../api";
import type { DiffTarget, Route } from "../store";

type Icon = Component<{ size?: number; class?: string }>;

/** An icon in the left rail with a view of its own, for things outside one workspace. */
export interface RailItem {
  id: string;
  label: string;
  icon: Icon;
  to: () => Route;
  /** True for the routes that belong to this view, so the rail marks it. */
  owns: (r: Route) => boolean;
  view: Component;
  /** The view fills the sidebar with a list of its own. */
  sidebar?: boolean;
  count?: () => number;
  /** The key after g that goes here. */
  gKey?: string;
}

/** A tab in the workspace's side panel. */
export interface PanelItem {
  id: string;
  label: string;
  icon: Icon;
  /** Without it the tab always shows. */
  available?: (ws: Workspace) => boolean;
  /** Why the tab does not show here, for the rail's menu. */
  missing?: string;
  badge?: Component<{ ws: Workspace }>;
  view: Component<{ ws: Workspace }>;
}

/** One source of pipelines in the workspace's Pipelines tab: a CI service, or a local runner. */
export interface PipelineSource {
  id: string;
  label: (ws: Workspace) => string;
  available: (ws: Workspace) => boolean;
  /** The status of the latest pipeline, in GitLab's words, for the dots on the rail and the workspace list. */
  status: (ws: Workspace) => string | null;
  view: Component<{ ws: Workspace }>;
}

/** A view that opens as a tab in a workspace, next to its terminals, for DiffTargets of this kind. */
export interface TabView {
  kind: NonNullable<DiffTarget["kind"]>;
  view: Component<{ target: DiffTarget; onClose: () => void }>;
}

export interface PaletteItem {
  id: string;
  group: string;
  title: string;
  hint?: string;
  keywords?: string;
  icon: JSX.Element;
  run: () => void;
}

export interface MenuEntry {
  label: string;
  icon: JSX.Element;
  run: () => void;
}

/**
 * A part of the app that not every user has, such as a CI service or a code host.
 * The core app knows only these places; a plugin that is off, or whose tool is missing, leaves no trace.
 */
export interface Plugin {
  id: string;
  name: string;
  description: string;
  icon: Icon;
  /** What goes wrong while the plugin is on, for its card and the dot on the Plugins icon. */
  problems?: () => string[];
  rail?: RailItem[];
  panels?: PanelItem[];
  pipelines?: PipelineSource[];
  tabs?: TabView[];
  palette?: () => PaletteItem[];
  workspaceMenu?: (ws: Workspace) => MenuEntry[];
  /** A chip in the workspace's header, such as the branch's merge request. */
  workspaceChip?: Component<{ ws: Workspace }>;
  settings?: Component;
}
