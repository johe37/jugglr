import { lazy } from "solid-js";
import { allMrs, attention } from "../../gitlab";
import { go, state } from "../../store";
import { Gitlab } from "../../components/icons";
import { RailBadge } from "../../components/ui";
import type { Plugin } from "../types";

const GitlabView = lazy(() => import("../../components/Gitlab").then((m) => ({ default: m.Gitlab })));
const ReviewPanel = lazy(() => import("./Review").then((m) => ({ default: m.ReviewPanel })));
const RemotePipeline = lazy(() => import("./Review").then((m) => ({ default: m.RemotePipeline })));
const MrTab = lazy(() => import("./Review").then((m) => ({ default: m.MrTab })));
const MrChip = lazy(() => import("./Review").then((m) => ({ default: m.MrChip })));

export const gitlab: Plugin = {
  id: "gitlab",
  name: "GitLab",
  description: "Merge requests, issues and To-Dos, a Review tab for the branch's MR, and its pipeline",
  icon: Gitlab,
  problems: () =>
    state.plugins?.gitlab?.on && !state.gitlab.enabled
      ? ["The sections list in config.toml has no GitLab section"]
      : state.gitlab.errors.map(([what, e]) => `${what[0]}${what.slice(1).toLowerCase()}: ${e}`),
  rail: [
    {
      id: "gitlab",
      label: "GitLab",
      icon: Gitlab,
      to: () => ({ view: "gitlab", key: null }),
      owns: (r) => r.view === "gitlab",
      view: GitlabView,
      sidebar: true,
      count: attention,
      gKey: "l",
    },
  ],
  panels: [
    {
      id: "review",
      label: "Review",
      icon: Gitlab,
      available: (ws) => !!ws.mr || ws.forge?.kind === "gitlab",
      missing: "no remote",
      badge: (p) => <RailBadge count={p.ws.mr?.threads.length} tone="waiting" />,
      view: ReviewPanel,
    },
  ],
  pipelines: [
    {
      id: "gitlab",
      label: () => "On GitLab",
      available: (ws) => !!ws.mr?.pipeline,
      status: (ws) => ws.mr?.pipeline ?? null,
      view: RemotePipeline,
    },
  ],
  tabs: [{ kind: "gitlab", view: MrTab }],
  workspaceChip: MrChip,
  workspaceMenu: (ws) => (ws.mr ? [{ label: `Go to !${ws.mr.iid} in GitLab`, icon: <Gitlab size={14} />, run: () => go({ view: "gitlab", key: ws.mr!.key }) }] : []),
  palette: () => [
    { id: "go-gitlab", group: "Go to", title: "GitLab", icon: <Gitlab size={15} />, run: () => go({ view: "gitlab", key: null }) },
    ...allMrs().map((m) => ({
      id: `mr:${m.key}`,
      group: "GitLab",
      title: `!${m.iid} ${m.title}`,
      hint: m.project.split("/").pop(),
      keywords: `${m.project} ${m.branch} ${m.author}`,
      icon: <Gitlab size={15} />,
      run: () => go({ view: "gitlab", key: m.key }),
    })),
    ...state.gitlab.issues.map((i) => ({
      id: `issue:${i.key}`,
      group: "GitLab",
      title: `#${i.iid} ${i.title}`,
      hint: i.project.split("/").pop(),
      keywords: `${i.project} ${i.labels.join(" ")}`,
      icon: <Gitlab size={15} />,
      run: () => go({ view: "gitlab", key: i.key }),
    })),
  ],
};
