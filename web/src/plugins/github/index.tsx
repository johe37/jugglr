import { lazy } from "solid-js";
import { go, state } from "../../store";
import { Github } from "../../components/icons";
import { RailBadge } from "../../components/ui";
import type { Plugin } from "../types";

const GithubView = lazy(() => import("./Github").then((m) => ({ default: m.GithubView })));
const PrPanel = lazy(() => import("./Github").then((m) => ({ default: m.PrPanel })));
const Checks = lazy(() => import("./Github").then((m) => ({ default: m.Checks })));

export const github: Plugin = {
  id: "github",
  name: "GitHub",
  description: "Pull requests and issues that wait for you, a tab for the branch's pull request, and its checks",
  icon: Github,
  problems: () => state.github?.errors.map(([what, e]) => `${what}: ${e}`) ?? [],
  rail: [
    {
      id: "github",
      label: "GitHub",
      icon: Github,
      to: () => ({ view: "github" }),
      owns: (r) => r.view === "github",
      view: GithubView,
      count: () => state.github?.reviews.length ?? 0,
      gKey: "h",
    },
  ],
  panels: [
    {
      id: "pr",
      label: "Pull request",
      icon: Github,
      available: (ws) => ws.forge?.kind === "github",
      missing: "not a GitHub repo",
      badge: (p) => <RailBadge count={p.ws.pr?.comments} tone="waiting" />,
      view: PrPanel,
    },
  ],
  pipelines: [
    {
      id: "github",
      label: () => "On GitHub",
      available: (ws) => !!ws.pr?.checks.length,
      status: (ws) => ws.pr?.status ?? null,
      view: Checks,
    },
  ],
  palette: () => [
    { id: "go-github", group: "Go to", title: "GitHub", icon: <Github size={15} />, run: () => go({ view: "github" }) },
    ...[...(state.github?.reviews ?? []), ...(state.github?.authored ?? [])].map((it) => ({
      id: `gh:${it.key}`,
      group: "GitHub",
      title: `#${it.number} ${it.title}`,
      hint: it.repo,
      keywords: `${it.repo} ${it.author}`,
      icon: <Github size={15} />,
      run: () => window.open(it.url, "_blank", "noopener"),
    })),
  ],
};
