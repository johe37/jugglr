import { ErrorBoundary, For, Match, Show, Switch, createEffect, createSignal, lazy, on, onCleanup, onMount } from "solid-js";
import { Dynamic } from "solid-js/web";
import { AgentPage, Agents } from "./components/Agents";
import { railItems } from "./plugins";
import { Menu, Puzzle, Workspaces, X } from "./components/icons";
import { NewAgent } from "./components/NewAgent";
import { ScheduleForm } from "./components/ScheduleForm";
import { OpenWorkspace } from "./components/OpenWorkspace";
import { AskKeeper, ChangesReview } from "./components/ChangesReview";
import { Eggs } from "./components/Eggs";
import { Confirm, Help, MODIFIERS, PrefixMenu, Toasts, isPrefixKey, pressPrefixed } from "./components/Overlays";
import { Palette } from "./components/Palette";
import { Settings } from "./components/Settings";
import { Sidebar, SidebarContent, SidebarFloat, SidebarRail } from "./components/Sidebar";
import { Button, Edge, Empty, IconButton, Resizer } from "./components/ui";
import { WorkspaceView } from "./components/WorkspaceView";
import {
  agentRoute,
  loaded,
  configProblems,
  connection,
  go,
  newChat,
  modalOpen,
  openPalette,
  route,
  setComposer,
  setHelpOpen,
  prefix,
  setPrefix,
  setSettingsOpen,
  state,
  store,
  theme,
} from "./store";
import { docked, focus, hasSidebar, navFloat, navWidth, peek, setPeek, showNav, toggleFocus, toggleNav, workspaceRoute } from "./layout";
import { atLeastMd, chordMod, cls, errorText } from "./util";

const ScheduledView = lazy(() => import("./components/Scheduled").then((m) => ({ default: m.ScheduledView })));
const SkillsView = lazy(() => import("./components/Skills").then((m) => ({ default: m.SkillsView })));
const ServersView = lazy(() => import("./components/Servers").then((m) => ({ default: m.ServersView })));
const Plugins = lazy(() => import("./components/Plugins").then((m) => ({ default: m.Plugins })));
const Insights = lazy(() => import("./components/Insights").then((m) => ({ default: m.Insights })));

const logo = new Image();
logo.src = "/favicon.png";

function drawFavicon(waiting: number, fill: string, ring: string) {
  const link = document.getElementById("favicon") as HTMLLinkElement;
  if (!waiting) {
    logo.onload = null;
    link.href = "/favicon.png";
    return;
  }
  if (!logo.complete) {
    logo.onload = () => drawFavicon(waiting, fill, ring);
    return;
  }
  // A logo that failed to load is complete but broken, and drawImage throws on it.
  if (!logo.naturalWidth) {
    link.href = "/favicon.png";
    return;
  }
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d")!;
  g.drawImage(logo, 0, 0, 64, 64);
  g.fillStyle = fill;
  g.strokeStyle = ring;
  g.lineWidth = 5;
  g.beginPath();
  g.arc(50, 14, 12, 0, Math.PI * 2);
  g.fill();
  g.stroke();
  link.href = c.toDataURL();
}

export function App() {
  const [drawer, setDrawer] = createSignal(false);
  let edgeX = 0;
  const [hiddenWarnings, setHiddenWarnings] = createSignal("");

  createEffect(() => {
    const n = store.waiting().length;
    document.title = n ? `(${n}) jugglr` : "jugglr";
    drawFavicon(n, theme().vars.waiting, theme().vars.bg);
    for (const m of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) m.content = theme().vars.bg;
  });

  // Single keys only act when nothing else wants the keyboard: inputs and terminals keep theirs.
  // Capture phase: this runs before the views' own keys, so "g a" never reaches the agents view as "a".
  let pendingG = 0;
  const onKey = (e: KeyboardEvent) => {
    // A terminal handles the prefix itself. isTrusted skips the keys pressPrefixed forwards.
    if (e.isTrusted && !(e.target as HTMLElement).closest(".xterm")) {
      if (isPrefixKey(e)) {
        e.preventDefault();
        setPrefix(prefix() === null ? "" : null);
        return;
      }
      if (prefix() !== null) {
        if (MODIFIERS.has(e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        pressPrefixed(e.key, e.shiftKey);
        return;
      }
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && !e.shiftKey) {
      if ((e.target as HTMLElement).closest(".xterm")) return;
      e.preventDefault();
      openPalette();
      return;
    }
    if (e.defaultPrevented || e.metaKey || chordMod(e)) return;
    if (modalOpen()) return;
    const t = e.target as HTMLElement;
    if (t.closest("input,textarea,select,[contenteditable],.xterm")) return;
    const k = e.key;
    if (pendingG && Date.now() - pendingG < 800) {
      pendingG = 0;
      if (k === "a") go({ view: "agents" });
      else if (k === "i") go({ view: "insights" });
      else if (k === "s") go({ view: "servers" });
      else if (k === "k") go({ view: "skills" });
      else if (k === "t") go({ view: "scheduled" });
      else {
        const x = railItems().find((r) => r.gKey === k);
        if (!x) return;
        go(x.to());
      }
      e.preventDefault();
      return;
    }
    switch (k) {
      case "g":
        pendingG = Date.now();
        break;
      case "n":
      case "N": {
        const r = route();
        setComposer({ path: r.view === "workspace" ? (state.workspaces.find((w) => w.name === r.name)?.path ?? null) : r.view === "open" ? r.path : null });
        break;
      }
      case "C":
        newChat();
        break;
      case "o":
        if (route().view === "agents" || route().view === "insights" || railItems().some((x) => x.owns(route()))) return;
        openPalette("open");
        break;
      case "O":
        openPalette("open");
        break;
      case "w": {
        const list = store.waiting();
        if (!list.length) return;
        const r = route();
        const cur = r.view === "workspace" ? list.findIndex((a) => a.window === r.window) : -1;
        go(agentRoute(list[(cur + 1) % list.length]));
        break;
      }
      case "|":
        toggleNav();
        break;
      case "z":
        toggleFocus();
        break;
      case "?":
        setHelpOpen(true);
        break;
      case ",":
        setSettingsOpen(true);
        break;
      case "/": {
        const f = document.querySelector<HTMLInputElement>("[data-filter]");
        if (!f) return openPalette();
        f.focus();
        break;
      }
      default:
        return;
    }
    e.preventDefault();
  };
  const disarm = (e: MouseEvent) => !(e.target as HTMLElement).closest?.("[data-prefix-menu]") && setPrefix(null);
  onMount(() => {
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("mousedown", disarm, true);
  });
  onCleanup(() => {
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("mousedown", disarm, true);
  });

  createEffect(() => {
    route();
    setDrawer(false);
  });

  return (
    <div class="flex h-full min-h-0">
      <Show when={atLeastMd()}>
        <Show
          when={!focus()}
          fallback={<Edge side="left" label="Leave focus mode (Z)" onClick={toggleNav} />}
        >
          <aside class="relative w-12 shrink-0 border-r border-line bg-panel">
            <SidebarRail />
            <Show when={hasSidebar() && !docked()}>
              <div
                data-nav-edge
                title="Drag or click to show the sidebar (|)"
                class={cls("absolute inset-y-0 -right-[3px] z-10 w-[5px] cursor-col-resize transition-colors hover:bg-accent/40", peek() && "bg-accent/40")}
                onPointerDown={(e) => {
                  edgeX = e.clientX;
                  navWidth.start(e, 1, navFloat);
                }}
                onPointerUp={(e) => Math.abs(e.clientX - edgeX) < 4 && setPeek(!peek())}
              />
            </Show>
          </aside>
          <Show when={hasSidebar()}>
          <Show when={docked()} fallback={<Show when={peek()}><SidebarFloat /></Show>}>
            {/* A collapsed sidebar keeps its edge, so a drag out of the rail brings it back. */}
            <aside class={cls("relative shrink-0 bg-panel", showNav() && "border-r border-line")} style={{ width: showNav() ? `${navWidth.width()}px` : "0px" }}>
              <Show when={showNav()}>
                <SidebarContent />
              </Show>
              <Resizer size={navWidth} side="right" label="Sidebar width" />
            </aside>
          </Show>
          </Show>
        </Show>
      </Show>
      <Show when={drawer()}>
        <div class="fixed inset-0 z-40 bg-black/30 md:hidden animate-fade-in" onClick={() => setDrawer(false)}>
          <aside class="h-full w-[272px] border-r border-line bg-panel shadow-float animate-slide-up" onClick={(e) => e.stopPropagation()}>
            <Sidebar onNavigate={() => setDrawer(false)} />
          </aside>
        </div>
      </Show>
      <div class="flex min-w-0 flex-1 flex-col">
        <div class="flex items-center gap-2 border-b border-line px-2 py-1.5 md:hidden">
          <IconButton label="Menu" onClick={() => setDrawer(true)}>
            <Menu size={17} />
          </IconButton>
          <img src="/logo.png" alt="" class="size-5" />
          <span class="text-base font-semibold">jugglr</span>
          <Show when={store.waiting().length}>
            <span class="ml-auto mr-2 rounded-full bg-waiting px-2 text-xs font-semibold leading-5 text-waiting-fg">{store.waiting().length} waiting</span>
          </Show>
        </div>
        <Show when={configProblems().length && configProblems().join("\n") !== hiddenWarnings()}>
          <div class="flex items-start gap-2 border-b border-waiting/30 bg-waiting-soft px-4 py-1.5 text-sm text-fg animate-fade-in">
            <div class="min-w-0 flex-1">
              <For each={configProblems()}>{(w) => <div>{w}</div>}</For>
            </div>
            <IconButton label="Hide until the page loads again" class="size-6 shrink-0" onClick={() => setHiddenWarnings(configProblems().join("\n"))}>
              <X size={14} />
            </IconButton>
          </div>
        </Show>
        <Show when={connection() === "offline"}>
          <div class="flex items-center justify-center gap-3 border-b border-danger/30 bg-danger-soft px-4 py-1.5 text-center text-sm text-danger animate-fade-in">
            <span>
              Lost the connection to jugglr. Reconnecting… Is <code class="font-mono">jugglr web</code> still running?
            </span>
            <button type="button" class="shrink-0 rounded-md px-1.5 font-medium underline underline-offset-2 hover:bg-danger/10" onClick={() => location.reload()}>
              Reload
            </button>
          </div>
        </Show>
        <main class={cls("min-h-0 flex-1", route().view === "workspace" || route().view === "agent" ? "overflow-hidden" : "overflow-y-auto")}>
          <ErrorBoundary fallback={(err, reset) => <Broken error={err} reset={reset} />}>
          <Switch>
            <Match when={route().view === "home"}>
              <Home />
            </Match>
            <Match when={route().view === "agents"}>
              <Agents />
            </Match>
            <Match when={railItems().find((x) => x.owns(route()))}>
              {(x) => <Dynamic component={x().view} />}
            </Match>
            <Match when={route().view === "insights"}>
              <Insights />
            </Match>
            <Match when={route().view === "skills"}>
              <SkillsView />
            </Match>
            <Match when={route().view === "scheduled"}>
              <ScheduledView />
            </Match>
            <Match when={route().view === "servers"}>
              <ServersView />
            </Match>
            <Match when={route().view === "plugins"}>
              <Plugins />
            </Match>
            <Match when={route().view === "gitlab" || route().view === "github"}>
              <Empty icon={<Puzzle size={22} />} title={`The ${route().view === "github" ? "GitHub" : "GitLab"} plugin is off`} class="mt-24">
                <Button variant="primary" onClick={() => go({ view: "plugins" })}>
                  Open Plugins
                </Button>
              </Empty>
            </Match>
            <Match when={(() => { const r = route(); return r.view === "open" ? r : null; })()}>
              {(r) => <OpenWorkspace path={r().path} />}
            </Match>
            <Match when={(() => { const r = route(); return r.view === "workspace" ? r : null; })()}>
              {(r) => <WorkspaceView name={r().name} window={r().window} />}
            </Match>
            <Match when={(() => { const r = route(); return r.view === "agent" ? r : null; })()}>
              {(r) => <AgentPage agentKey={r().key} />}
            </Match>
          </Switch>
          </ErrorBoundary>
        </main>
      </div>
      <Palette />
      <NewAgent />
      <ScheduleForm />
      <ChangesReview />
      <AskKeeper />
      <Eggs />
      <Help />
      <Settings />
      <Confirm />
      <Toasts />
      <PrefixMenu />
    </div>
  );
}

/** A view that threw. Without this the whole page stops updating until it loads again. */
/** The start page: the workspace you left, else the first one, once the hub's state is in. */
function Home() {
  createEffect(() => {
    if (!loaded()) return;
    const to = workspaceRoute();
    if (to) go(to, true);
  });
  return (
    <Show when={loaded()}>
      <Empty icon={<Workspaces size={22} />} title="No workspaces open" class="h-full">
        Open a folder to start juggling.
        <Button class="mt-4" onClick={() => openPalette("open")}>
          Open a workspace
        </Button>
      </Empty>
    </Show>
  );
}

function Broken(p: { error: unknown; reset: () => void }) {
  console.error(p.error);
  createEffect(on(route, p.reset, { defer: true }));
  return (
    <div class="grid h-full place-items-center p-6">
      <div class="flex max-w-xl flex-col items-center gap-3 text-center">
        <div class="font-medium text-fg">This view broke.</div>
        <pre class="max-h-60 w-full overflow-auto whitespace-pre-wrap rounded-lg bg-danger-soft p-3 text-left font-mono text-xs text-danger">{errorText(p.error)}</pre>
        <div class="flex gap-2">
          <button type="button" class="rounded-lg border border-line-strong bg-raised px-3 py-1 text-sm hover:bg-hover" onClick={p.reset}>
            Try again
          </button>
          <button type="button" class="rounded-lg border border-line-strong bg-raised px-3 py-1 text-sm hover:bg-hover" onClick={() => location.reload()}>
            Reload
          </button>
        </div>
      </div>
    </div>
  );
}
