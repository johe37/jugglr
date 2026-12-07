import { lazy } from "solid-js";
import { setPanelTab, showPanel, togglePanel } from "../../layout";
import { Pipeline } from "../../components/icons";
import { state } from "../../store";
import type { Plugin } from "../types";

const LocalPipelines = lazy(() => import("../../components/LocalPipelines").then((m) => ({ default: m.LocalPipelines })));
const PipelinePane = lazy(() => import("../../components/LocalPipelines").then((m) => ({ default: m.PipelinePane })));
const RunPane = lazy(() => import("../../components/LocalPipelines").then((m) => ({ default: m.RunPane })));
const RunnerSettings = lazy(() => import("../../components/Settings").then((m) => ({ default: m.RunnerSettings })));

export const glci: Plugin = {
  id: "glci",
  name: "Local pipelines",
  description: "Run a repo's .gitlab-ci.yml on this machine with glci",
  icon: Pipeline,
  // An old glci has no version command, and lacks flags jugglr uses.
  problems: () => (state.plugins?.glci?.found && !state.plugins.glci.version ? ["glci did not report its version. It may be too old for jugglr: install the latest main, see docs/ci.md"] : []),
  pipelines: [
    {
      id: "glci",
      label: () => "On this machine",
      available: (ws) => !!ws.ci,
      status: (ws) => ws.ci?.latest?.status ?? null,
      view: LocalPipelines,
    },
  ],
  tabs: [
    { kind: "pipeline", view: PipelinePane },
    { kind: "run", view: RunPane },
  ],
  workspaceMenu: (ws) =>
    ws.ci
      ? [
          {
            label: "Local pipelines",
            icon: <Pipeline size={14} />,
            run: () => {
              if (!showPanel()) togglePanel();
              setPanelTab("ci");
            },
          },
        ]
      : [],
  settings: RunnerSettings,
};
