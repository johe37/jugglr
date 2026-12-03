import { For, Show, createResource, createSignal, type JSX } from "solid-js";
import { getJSON, type ReviewPrompts, type RunnerVariable } from "../api";
import { DEFAULT_PROMPT, loadPrompts } from "../prompts";
import {
  act,
  ask,
  configProblems,
  connection,
  enableNotifications,
  isBusy,
  notifyPermission,
  openPalette,
  pickTheme,
  setHelpOpen,
  setSettingsOpen,
  settingsOpen,
  state,
  theme,
  themeChoice,
} from "../store";
import {
  TERM_SIZES,
  type SettingMeta,
  accentColor,
  accentColorMeta,
  agentViewMeta,
  keyLabels,
  keyLabelsMeta,
  setKeyLabels,
  notifyFinishedMeta,
  notifyInFocusMeta,
  notifySoundMeta,
  notifyWaitingMeta,
  saveScope,
  setSaveScope,
  showFiveHourMeta,
  showTokensMeta,
  showWeeklyMeta,
  tabsModeMeta,
  termFontSizeMeta,
  agentView,
  notifyFinished,
  notifyInFocus,
  notifySound,
  notifyWaiting,
  resetBrowserSettings,
  setAccentColor,
  setAgentView,
  setNotifyFinished,
  setNotifyInFocus,
  setNotifySound,
  setNotifyWaiting,
  setShowFiveHour,
  setShowTokens,
  setShowWeekly,
  setTabsMode,
  setTermFontSize,
  showFiveHour,
  showTokens,
  showWeekly,
  tabsMode,
  termFontSize,
  PANEL_TAB_IDS,
  SIDEBAR_ITEMS,
  panelTabHidden,
  panelTabLabels,
  panelTabLabelsMeta,
  panelTabsHiddenMeta,
  setPanelTabLabels,
  setSidebarNav,
  sidebarHidden,
  sidebarHiddenMeta,
  sidebarNav,
  sidebarNavMeta,
  togglePanelTabHidden,
  toggleSidebarHidden,
} from "../settings";
import { cls, keyText } from "../util";
import { X } from "./icons";
import { Button, IconButton, SectionTitle } from "./ui";
import { VariableRows, type VarRow } from "./Variables";

function Section(p: { title: string; children: JSX.Element }) {
  return (
    <section class="border-t border-line py-4 first:border-t-0 first:pt-0">
      <SectionTitle class="mb-3">{p.title}</SectionTitle>
      <div class="flex flex-col gap-3">{p.children}</div>
    </section>
  );
}

function Row(p: { label: string; hint?: JSX.Element; meta?: SettingMeta; children: JSX.Element }) {
  return (
    <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
      <div class="min-w-0">
        <div class="text-base text-fg">{p.label}</div>
        <Show when={p.hint}>
          <div class="text-sm text-fg-3">{p.hint}</div>
        </Show>
        <Show when={p.meta?.source() === "browser"}>
          <BrowserOnly useShared={p.meta!.useShared} />
        </Show>
      </div>
      <div class="flex shrink-0 items-center gap-2">{p.children}</div>
    </div>
  );
}

function BrowserOnly(p: { useShared: () => void }) {
  return (
    <div class="text-sm text-fg-3">
      This browser only.{" "}
      <button class="text-accent hover:underline" onClick={() => p.useShared()}>
        Use config.toml
      </button>
    </div>
  );
}

const ACCENTS = ["#e07b53", "#e5484d", "#d6409f", "#8e4ec6", "#3e63dd", "#0090ff", "#12a594", "#30a46c", "#f5a524"];

function AccentPicker() {
  const swatch = (c: string, label: string, selected: boolean, onClick: () => void) => (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={selected}
      class={cls("size-5 rounded-full border border-line-strong transition-transform hover:scale-110", selected && "ring-2 ring-fg ring-offset-2 ring-offset-raised")}
      style={{ background: c }}
      onClick={onClick}
    />
  );
  return (
    <div class="flex flex-wrap items-center gap-1.5">
      <For each={ACCENTS}>{(c) => swatch(c, c, accentColor().toLowerCase() === c, () => setAccentColor(c))}</For>
      <label
        title="Pick any color"
        class={cls(
          "relative grid size-5 cursor-pointer place-items-center overflow-hidden rounded-full border border-line-strong text-xs text-fg-2 hover:scale-110",
          accentColor() && !ACCENTS.includes(accentColor().toLowerCase()) && "ring-2 ring-fg ring-offset-2 ring-offset-raised",
        )}
        style={{ background: accentColor() && !ACCENTS.includes(accentColor().toLowerCase()) ? accentColor() : "conic-gradient(red, yellow, lime, cyan, blue, magenta, red)" }}
      >
        <input type="color" class="absolute inset-0 opacity-0" value={accentColor() || "#e07b53"} onInput={(e) => setAccentColor(e.currentTarget.value, 300)} />
      </label>
      <Show when={accentColor()}>
        <Button size="sm" variant="ghost" onClick={() => setAccentColor("")}>
          Theme default
        </Button>
      </Show>
    </div>
  );
}

/** Each chip shows or hides one item. */
function Chips<T extends string>(p: { items: readonly T[]; labels: Record<T, string>; hidden: (x: T) => boolean; toggle: (x: T) => void; label: string }) {
  return (
    <div class="flex flex-wrap gap-1.5" role="group" aria-label={p.label}>
      <For each={p.items}>
        {(x) => (
          <button
            aria-pressed={!p.hidden(x)}
            class={cls("rounded-lg border px-2.5 py-1 text-sm", p.hidden(x) ? "border-line text-fg-3 line-through hover:bg-hover hover:text-fg-2" : "border-accent bg-accent/10 text-fg")}
            onClick={() => p.toggle(x)}
          >
            {p.labels[x]}
          </button>
        )}
      </For>
    </div>
  );
}

export function Segmented<T extends string | number>(p: { value: T; options: [T, string][]; onChange: (v: T) => void; label: string }) {
  return (
    <div class="flex rounded-lg bg-hover p-0.5 text-sm" role="radiogroup" aria-label={p.label}>
      <For each={p.options}>
        {([v, label]) => (
          <button
            role="radio"
            aria-checked={p.value === v}
            class={cls("rounded-md px-2.5 py-1", p.value === v ? "bg-raised text-fg shadow-soft" : "text-fg-2 hover:text-fg")}
            onClick={() => p.onChange(v)}
          >
            {label}
          </button>
        )}
      </For>
    </div>
  );
}

/** The agent lives in config.toml, not in the browser: the hub starts it, for every browser. */
function AgentSetting() {
  const [draft, setDraft] = createSignal<string | null>(null);
  const value = () => draft() ?? state.agent.command;
  const save = async () => {
    const command = value().trim();
    if (!command || command === state.agent.command) return setDraft(null);
    const r = await act({ type: "set_agent", command }, { key: "set-agent" });
    if (r.ok) setDraft(null);
  };
  return (
    <Section title="Agent">
      <Row
        label="Command"
        hint={
          <Show when={state.agent.installed} fallback={<span class="text-danger">{state.agent.name} is not in PATH</span>}>
            Saved in config.toml, for the hub and every browser
          </Show>
        }
      >
        <input
          list="jugglr-agents"
          value={value()}
          onInput={(e) => setDraft(e.currentTarget.value)}
          onKeyDown={(e) => e.key === "Enter" && void save()}
          aria-label="Agent command"
          spellcheck={false}
          class="w-44 rounded-lg border border-line-strong bg-bg px-2.5 py-1 font-mono text-sm text-fg outline-none focus:border-accent/60"
        />
        <datalist id="jugglr-agents">
          <For each={state.agent.known}>{(k) => <option value={k} />}</For>
        </datalist>
        <Button size="sm" onClick={save} loading={isBusy("set-agent")} disabled={draft() === null}>
          Save
        </Button>
      </Row>
      <p class="text-sm text-fg-3">
        Claude Code reports its status through hooks and has a chat view. Other agents run in a terminal window and show as working while their screen changes.
      </p>
    </Section>
  );
}

/** Saved as files next to config.toml, so the hub and every browser use the same prompts. */
function PromptSettings() {
  const [prompts, { refetch }] = createResource(loadPrompts);
  return (
    <Section title="Review prompts">
      <p class="text-sm text-fg-3">With more than one prompt of a kind, a review asks which one to start with. The hub's c key uses the default.</p>
      <Show when={prompts()} fallback={<p class="text-sm text-fg-3">{prompts.error ? `Could not load the prompts: ${(prompts.error as Error).message}` : "Loading…"}</p>}>
        <For each={prompts()}>{(kind) => <PromptKindSetting kind={kind} saved={refetch} />}</For>
      </Show>
    </Section>
  );
}

/** Saved in runner.toml next to config.toml. Every local pipeline gets these, as the jobs on a GitLab runner get the runner's. */
function RunnerSettings() {
  const [saved, { refetch }] = createResource(() => getJSON<{ variable?: RunnerVariable[] }>("/api/ci/runner").then((r) => r.variable ?? []));
  const [draft, setDraft] = createSignal<VarRow[] | null>(null);
  const rows = (): VarRow[] => draft() ?? saved() ?? [];
  const busy = () => isBusy("ci-runner");
  const save = async () => {
    const variables = rows()
      .filter((v) => v.key.trim() || (v.file && v.path?.trim()))
      .map((v) => ({ key: v.key, value: v.value, file: v.file, path: v.file ? (v.path ?? "") : "" }));
    const r = await act({ type: "ci_runner", variables }, { key: "ci-runner" });
    if (!r.ok) return;
    await refetch();
    setDraft(null);
  };
  return (
    <Section title="Local pipelines">
      <div class="flex flex-col gap-2">
        <div class="text-base text-fg">Runner variables</div>
        <p class="text-sm text-fg-3">
          Every local pipeline gets these, as the jobs on a GitLab runner get the variables and files of the runner. Use it for a CA file, for example. A File variable holds the path of a file with the
          content. Give a path to put the file there too, as a runner that mounts it.
        </p>
        <Show when={!saved.error} fallback={<p class="text-sm text-danger">Could not load the runner variables: {(saved.error as Error).message}</p>}>
          <VariableRows rows={rows()} set={setDraft} paths />
        </Show>
        <div class="flex justify-end gap-2">
          <Show when={draft() !== null}>
            <Button size="sm" onClick={() => setDraft(null)}>
              Cancel
            </Button>
          </Show>
          <Button size="sm" variant="primary" onClick={() => void save()} loading={busy()} disabled={draft() === null}>
            Save
          </Button>
        </div>
      </div>
    </Section>
  );
}

function PromptKindSetting(p: { kind: ReviewPrompts; saved: () => void }) {
  const [selected, setSelected] = createSignal(DEFAULT_PROMPT);
  /** A name typed for a new variant, not saved yet. */
  const [adding, setAdding] = createSignal<string | null>(null);
  const [draft, setDraft] = createSignal<string | null>(null);
  const variant = () => p.kind.variants.find((v) => v.name === selected());
  const saved = () => (adding() !== null ? "" : (variant()?.text ?? ""));
  const value = () => draft() ?? (adding() !== null ? p.kind.default : saved());
  const busy = () => isBusy(`set-prompt:${p.kind.kind}`);
  const pick = (name: string) => {
    setSelected(name);
    setAdding(null);
    setDraft(null);
  };
  const save = async (name: string, text: string) => {
    const r = await act({ type: "set_prompt", kind: p.kind.kind, name, text }, { key: `set-prompt:${p.kind.kind}` });
    if (!r.ok) return;
    pick(text.trim() || name === DEFAULT_PROMPT ? name : DEFAULT_PROMPT);
    p.saved();
  };
  const newName = () => (adding() ?? "").trim();
  const canSave = () => (adding() !== null ? !!newName() && !p.kind.variants.some((v) => v.name === newName()) && !!value().trim() : draft() !== null && draft() !== saved());
  const remove = () => {
    const name = selected();
    ask({ title: `Remove the prompt ${name}?`, body: `It deletes ${p.kind.dir}/${name}.md.`, confirm: "Remove", danger: true, run: () => void save(name, "") });
  };
  const chip = (on: boolean) => cls("rounded-lg border px-2.5 py-1 font-mono text-sm", on ? "border-accent bg-accent/10 text-fg" : "border-line text-fg-2 hover:bg-hover hover:text-fg");
  return (
    <div class="flex flex-col gap-2">
      <div class="text-base text-fg">{p.kind.label}</div>
      <div class="flex flex-wrap gap-1.5" role="radiogroup" aria-label={`${p.kind.label} prompts`}>
        <For each={p.kind.variants}>
          {(v) => (
            <button role="radio" aria-checked={adding() === null && selected() === v.name} class={chip(adding() === null && selected() === v.name)} onClick={() => pick(v.name)}>
              {v.name}
            </button>
          )}
        </For>
        <button class={chip(adding() !== null)} onClick={() => (setAdding(""), setDraft(null))}>
          + New
        </button>
      </div>
      <Show when={adding() !== null}>
        <input
          value={adding() ?? ""}
          onInput={(e) => setAdding(e.currentTarget.value)}
          placeholder="Name, e.g. security"
          aria-label="Name of the new prompt"
          maxLength={40}
          spellcheck={false}
          class="w-56 rounded-lg border border-line-strong bg-bg px-2.5 py-1 font-mono text-sm text-fg outline-none focus:border-accent/60"
        />
      </Show>
      <textarea
        rows={5}
        value={value()}
        onInput={(e) => setDraft(e.currentTarget.value)}
        aria-label={`${p.kind.label} prompt`}
        spellcheck={false}
        class="w-full resize-y rounded-lg border border-line-strong bg-bg px-2.5 py-1.5 font-mono text-sm text-fg outline-none focus:border-accent/60"
      />
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="text-sm text-fg-3">
          Placeholders:{" "}
          <For each={p.kind.placeholders}>
            {(n, i) => (
              <>
                <code class="font-mono text-fg-2">{`{${n}}`}</code>
                {i() < p.kind.placeholders.length - 1 ? ", " : ""}
              </>
            )}
          </For>
          <Show when={p.kind.kind === "merge-request"}>. jugglr adds the request for findings in the diff after the prompt.</Show>
        </div>
        <div class="flex gap-2">
          <Show when={adding() !== null}>
            <Button size="sm" onClick={() => pick(selected())}>
              Cancel
            </Button>
          </Show>
          <Show when={adding() === null && selected() === DEFAULT_PROMPT && (variant()?.custom || draft() !== null)}>
            <Button size="sm" onClick={() => save(DEFAULT_PROMPT, "")} disabled={busy()}>
              Reset
            </Button>
          </Show>
          <Show when={adding() === null && selected() !== DEFAULT_PROMPT}>
            <Button size="sm" variant="danger" onClick={remove} disabled={busy()}>
              Remove
            </Button>
          </Show>
          <Button size="sm" variant="primary" onClick={() => save(adding() !== null ? newName() : selected(), value())} loading={busy()} disabled={!canSave()}>
            Save
          </Button>
        </div>
      </div>
    </div>
  );
}

function Toggle(p: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      role="switch"
      aria-checked={p.on}
      aria-label={p.label}
      disabled={p.disabled}
      class={cls("relative h-5 w-9 rounded-full transition-colors disabled:opacity-40", p.on ? "bg-accent" : "bg-line-strong")}
      onClick={() => p.onChange(!p.on)}
    >
      <span class={cls("absolute top-0.5 size-4 rounded-full bg-white shadow-soft transition-[left]", p.on ? "left-[18px]" : "left-0.5")} />
    </button>
  );
}

const PERMISSION: Record<NotificationPermission, string> = {
  granted: "On in this browser",
  denied: "Blocked: allow them in the browser's site settings",
  default: "Not turned on yet",
};

export function Settings() {
  const close = () => setSettingsOpen(false);
  const granted = () => notifyPermission() === "granted";
  return (
    <Show when={settingsOpen()}>
      <div class="fixed inset-0 z-50 grid place-items-center bg-black/30 px-4 backdrop-blur-[2px] animate-fade-in" onMouseDown={(e) => e.target === e.currentTarget && close()}>
        <div
          class="flex max-h-[min(44rem,calc(100vh-2rem))] w-full max-w-xl flex-col rounded-xl border border-line-strong bg-raised shadow-float outline-none animate-pop-in"
          role="dialog"
          aria-label="Settings"
          tabIndex={-1}
          ref={(el) => queueMicrotask(() => el.focus())}
          onKeyDown={(e) => e.key === "Escape" && close()}
        >
          <div class="flex items-center px-6 pb-3 pt-5">
            <h2 class="text-lg font-semibold text-fg">Settings</h2>
            <IconButton label="Close (Esc)" class="ml-auto" onClick={close}>
              <X size={16} />
            </IconButton>
          </div>
          <div class="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
            <div class="mb-4">
              <Row
                label="Save changes for"
                hint={
                  <Show when={saveScope() === "all"} fallback={<>Only here. A value saved in this browser wins over config.toml.</>}>
                    Every browser: in the [web] table of config.toml
                  </Show>
                }
              >
                <Segmented
                  label="Save changes for"
                  value={saveScope()}
                  onChange={setSaveScope}
                  options={[
                    ["all", "Every browser"],
                    ["browser", "This browser"],
                  ]}
                />
              </Row>
            </div>

            <AgentSetting />
            <PromptSettings />
            <RunnerSettings />

            <Section title="Appearance">
              <Row
                label="Theme"
                hint={
                  <Show when={themeChoice()} fallback={<>web_theme in config.toml</>}>
                    <BrowserOnly useShared={() => pickTheme(null)} />
                  </Show>
                }
              >
                <span class="text-sm text-fg-2">{theme().label}</span>
                <Button size="sm" onClick={() => (close(), openPalette("theme"))}>
                  Change…
                </Button>
              </Row>
              <Row label="Shortcut keys" hint="How the app writes keys such as Command and Shift" meta={keyLabelsMeta}>
                <Segmented
                  label="Shortcut keys"
                  value={keyLabels()}
                  onChange={setKeyLabels}
                  options={[
                    ["words", keyText("Mod Shift", "words").replace("+", " ")],
                    ["symbols", keyText("Mod Shift", "symbols").replace("+", " ")],
                  ]}
                />
              </Row>
              <Row label="Accent color" hint="Overrides the theme's accent" meta={accentColorMeta}>
                <AccentPicker />
              </Row>
            </Section>

            <Section title="Layout">
              <Row label="Windows in a workspace" hint="Tabs above the content, a tree in the sidebar, or both" meta={tabsModeMeta}>
                <Segmented
                  label="Windows in a workspace"
                  value={tabsMode()}
                  onChange={setTabsMode}
                  options={[
                    ["both", "Both"],
                    ["tabs", "Tabs"],
                    ["tree", "Tree"],
                  ]}
                />
              </Row>
              <Row label="Sidebar items" hint="Hidden items stay in the palette and keep their keys" meta={sidebarHiddenMeta}>
                <Chips label="Sidebar items" items={SIDEBAR_ITEMS} labels={{ insights: "Insights", gitlab: "GitLab", shortcuts: "Shortcuts" }} hidden={sidebarHidden} toggle={toggleSidebarHidden} />
              </Row>
              <Row label="Sidebar views" hint="Agents, Insights and GitLab as a list or a row of icons" meta={sidebarNavMeta}>
                <Segmented
                  label="Sidebar views"
                  value={sidebarNav()}
                  onChange={setSidebarNav}
                  options={[
                    ["list", "List"],
                    ["icons", "Icons"],
                  ]}
                />
              </Row>
              <Row label="Side panel tabs" hint="Pipelines shows only where there is a CI config" meta={panelTabsHiddenMeta}>
                <Chips label="Side panel tabs" items={PANEL_TAB_IDS} labels={{ agents: "Agents", files: "Files", git: "Git", ci: "Pipelines" }} hidden={panelTabHidden} toggle={togglePanelTabHidden} />
              </Row>
              <Row label="Side panel labels" hint="Auto shows text when it fits" meta={panelTabLabelsMeta}>
                <Segmented
                  label="Side panel labels"
                  value={panelTabLabels()}
                  onChange={setPanelTabLabels}
                  options={[
                    ["auto", "Auto"],
                    ["labels", "Text"],
                    ["icons", "Icons"],
                  ]}
                />
              </Row>
              <Row label="5-hour limit" hint="Meter in the sidebar" meta={showFiveHourMeta}>
                <Toggle label="5-hour limit" on={showFiveHour()} onChange={setShowFiveHour} />
              </Row>
              <Row label="Weekly limit" hint="Meter in the sidebar" meta={showWeeklyMeta}>
                <Toggle label="Weekly limit" on={showWeekly()} onChange={setShowWeekly} />
              </Row>
              <Row label="Tokens spent" hint="Under each limit meter" meta={showTokensMeta}>
                <Toggle label="Tokens spent" on={showTokens()} onChange={setShowTokens} />
              </Row>
            </Section>

            <Section title="Agents">
              <Row label="Open agents in" hint="Press V in a workspace to switch" meta={agentViewMeta}>
                <Segmented
                  label="Open agents in"
                  value={agentView()}
                  onChange={setAgentView}
                  options={[
                    ["terminal", "Terminal"],
                    ["chat", "Chat"],
                    ["last", "Last used"],
                  ]}
                />
              </Row>
            </Section>

            <Section title="Terminal">
              <Row label="Font size" meta={termFontSizeMeta}>
                <select
                  class="rounded-md border border-line bg-bg px-2 py-1 text-sm text-fg"
                  value={termFontSize()}
                  onChange={(e) => setTermFontSize(Number(e.currentTarget.value))}
                >
                  <For each={TERM_SIZES}>{(n) => <option value={n}>{n} px</option>}</For>
                </select>
              </Row>
            </Section>

            <Section title="Notifications">
              <Row label="Browser notifications" hint={PERMISSION[notifyPermission()]}>
                <Show when={!granted()}>
                  <Button size="sm" onClick={enableNotifications}>
                    Turn on
                  </Button>
                </Show>
              </Row>
              <Row label="An agent waits for you" meta={notifyWaitingMeta}>
                <Toggle label="An agent waits for you" on={notifyWaiting()} onChange={setNotifyWaiting} disabled={!granted()} />
              </Row>
              <Row label="An agent finishes its turn" meta={notifyFinishedMeta}>
                <Toggle label="An agent finishes its turn" on={notifyFinished()} onChange={setNotifyFinished} disabled={!granted()} />
              </Row>
              <Row label="Sound" hint="Only for agents that wait for you" meta={notifySoundMeta}>
                <Toggle label="Sound" on={notifySound()} onChange={setNotifySound} disabled={!granted()} />
              </Row>
              <Row label="Notify while jugglr is in view" hint="Also when the tab is visible and focused" meta={notifyInFocusMeta}>
                <Toggle label="Notify while jugglr is in view" on={notifyInFocus()} onChange={setNotifyInFocus} disabled={!granted()} />
              </Row>
            </Section>

            <Section title="About">
              <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
                <dt class="text-fg-3">Version</dt>
                <dd class="font-mono text-fg-2">{state.version || "…"}</dd>
                <Show when={state.commit}>
                  <dt class="text-fg-3">Commit</dt>
                  <dd class="font-mono text-fg-2">{state.commit}</dd>
                </Show>
                <dt class="text-fg-3">Server</dt>
                <dd class="truncate font-mono text-fg-2">{location.host}</dd>
                <dt class="text-fg-3">Connection</dt>
                <dd class="text-fg-2">{connection() === "live" ? "Live" : connection() === "connecting" ? "Connecting" : "Offline"}</dd>
                <dt class="text-fg-3">Config</dt>
                <dd class="truncate font-mono text-fg-2">~/.config/jugglr/config.toml</dd>
                <Show when={configProblems().length}>
                  <dt class="text-fg-3">Problems</dt>
                  <dd class="text-danger">
                    <For each={configProblems()}>{(w) => <div>{w}</div>}</For>
                  </dd>
                </Show>
                <dt class="text-fg-3">Chats</dt>
                <dd class="truncate font-mono text-fg-2">{state.chat_dir}</dd>
              </dl>
              <div class="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => (close(), setHelpOpen(true))}>
                  Keyboard shortcuts
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  class="text-danger"
                  onClick={() =>
                    ask({
                      title: "Reset settings?",
                      body: "It forgets this browser's settings, the theme, the layout and the last shown windows. Claude's review findings and the files you marked as viewed stay. The page then loads again.",
                      confirm: "Reset",
                      danger: true,
                      run: resetBrowserSettings,
                    })
                  }
                >
                  Reset settings
                </Button>
              </div>
            </Section>
          </div>
        </div>
      </div>
    </Show>
  );
}
