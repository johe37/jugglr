import { For, Show, createEffect, createMemo, createSignal, on } from "solid-js";
import { confirmBox, dismiss, helpOpen, prefix, setConfirmBox, setHelpOpen, setPrefix, toasts } from "../store";
import { cls } from "../util";
import { paneCommands } from "../layout";
import { Check, X } from "./icons";
import { Button, IconButton, Kbd, SectionTitle } from "./ui";
import { COMMANDS, desktop, keyCaps, keysFor } from "../keymap";

export function Toasts() {
  return (
    <div class="pointer-events-none fixed bottom-4 right-4 z-[60] flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2" aria-live="polite">
      <For each={toasts()}>
        {(t) => (
          <div
            class={cls(
              "pointer-events-auto flex items-start gap-2.5 rounded-xl border bg-raised px-3.5 py-2.5 text-base shadow-float animate-slide-up",
              t.error ? "border-danger/40" : "border-line-strong",
            )}
          >
            <span class={cls("mt-0.5 grid size-4 shrink-0 place-items-center rounded-full", t.error ? "bg-danger text-white" : "bg-idle text-white dark:text-[#06140c]")}>
              {t.error ? <X size={10} stroke-width={3} /> : <Check size={10} stroke-width={3} />}
            </span>
            <span class="min-w-0 flex-1 break-words text-fg">{t.text}</span>
            <Show when={t.action}>
              {(a) => (
                <button
                  class="-my-0.5 shrink-0 rounded-md px-1.5 py-0.5 font-medium text-accent hover:bg-hover"
                  onClick={() => {
                    dismiss(t.id);
                    a().run();
                  }}
                >
                  {a().label}
                </button>
              )}
            </Show>
            <button class="-mr-1 shrink-0 text-fg-3 hover:text-fg" onClick={() => dismiss(t.id)} aria-label="Dismiss">
              <X size={14} />
            </button>
          </div>
        )}
      </For>
    </div>
  );
}

export function Confirm() {
  let ok!: HTMLButtonElement;
  let field: HTMLInputElement | undefined;
  const [choice, setChoice] = createSignal<string>();
  const [text, setText] = createSignal("");
  createEffect(
    on(confirmBox, (c) => {
      setChoice(c?.choices?.[0]);
      setText("");
      if (c) queueMicrotask(() => (c.input ? field : ok)?.focus());
    }),
  );
  const close = () => setConfirmBox(null);
  const confirm = () => {
    const c = confirmBox();
    if (!c || (c.input && !c.input.optional && !text().trim())) return;
    // Take the action first: the box's contents are gone once it closes.
    const run = c.run;
    const picked = c.input ? text().trim() : choice();
    const chosen = choice();
    close();
    run(picked, chosen);
  };
  return (
    <Show when={confirmBox()}>
      {(c) => (
        <div class="fixed inset-0 z-[55] grid place-items-center bg-black/35 px-4 backdrop-blur-[2px] animate-fade-in" onMouseDown={(e) => e.target === e.currentTarget && close()}>
          <div
            class="w-full max-w-md rounded-xl border border-line-strong bg-raised p-5 shadow-float animate-pop-in"
            role="alertdialog"
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape") close();
            }}
          >
            <h2 class="text-lg font-semibold text-fg">{c().title}</h2>
            <Show when={c().body}>
              <p class="mt-1.5 text-fg-2">{c().body}</p>
            </Show>
            <Show when={c().choices?.length}>
              <div class="mt-3 flex flex-wrap gap-1.5" role="radiogroup">
                <For each={c().choices}>
                  {(name) => (
                    <button
                      role="radio"
                      aria-checked={choice() === name}
                      class={cls(
                        "rounded-lg border px-2.5 py-1 font-mono text-sm",
                        choice() === name ? "border-accent bg-accent/10 text-fg" : "border-line text-fg-2 hover:bg-hover hover:text-fg",
                      )}
                      onClick={() => setChoice(name)}
                    >
                      {name}
                    </button>
                  )}
                </For>
              </div>
            </Show>
            <Show when={c().input}>
              {(i) => {
                const suggestions = createMemo(() => i().suggest?.(text().trim()) ?? []);
                return (
                  <>
                    <input
                      ref={field}
                      value={text()}
                      onInput={(e) => setText(e.currentTarget.value)}
                      onKeyDown={(e) => e.key === "Enter" && !e.isComposing && confirm()}
                      placeholder={i().placeholder}
                      aria-label={i().placeholder}
                      class="mt-3 h-8 w-full rounded-md border border-line-strong bg-panel px-2 font-mono text-sm outline-none placeholder:text-fg-3 focus:border-accent/60"
                    />
                    <Show when={suggestions().length}>
                      <div class="mt-2 max-h-52 overflow-y-auto rounded-lg border border-line bg-panel p-1" role="listbox">
                        <For each={suggestions()}>
                          {(s) => (
                            <button
                              role="option"
                              class="flex w-full items-baseline gap-3 rounded-md px-2 py-1 text-left text-fg-2 hover:bg-hover hover:text-fg"
                              onClick={() => {
                                setText(s.value);
                                confirm();
                              }}
                            >
                              <span class="min-w-0 truncate font-mono text-sm">{s.label}</span>
                              <span class="ml-auto shrink-0 text-xs text-fg-3">{s.detail}</span>
                            </button>
                          )}
                        </For>
                      </div>
                    </Show>
                    <Show when={i().note}>{(note) => <p class="mt-1.5 text-sm text-fg-3">{note()(text().trim())}</p>}</Show>
                  </>
                );
              }}
            </Show>
            <div class="mt-5 flex justify-end gap-2">
              <Button variant="ghost" onClick={close}>
                Cancel
              </Button>
              <Button
                ref={ok}
                variant={c().danger ? "danger" : "primary"}
                disabled={!!c().input && !c().input!.optional && !text().trim()}
                onClick={confirm}
              >
                {typeof c().confirm === "function" ? (c().confirm as (t: string) => string)(text().trim()) : (c().confirm as string)}
              </Button>
            </div>
          </div>
        </div>
      )}
    </Show>
  );
}

const KEYS: [string, [string, string][]][] = [
  [
    "Everywhere",
    [
      ["Mod k", "Search and run anything"],
      ["Ctrl Shift k", "Palette, from inside a terminal"],
      ["Ctrl .", "Shortcut menu, also from inside a terminal"],
      ["n", "New agent with a task"],
      ["Shift c", "New chat: Claude outside any repo"],
      ["o", "Open a workspace"],
      ["g a / g k / g t / g s / g i", "Go to agents / skills / scheduled / dev servers / insights"],
      ["w", "Next agent that needs you"],
      ["|", "Hide or show the sidebar"],
      ["z", "Focus mode: only the content"],
      [",", "Settings"],
      ["?", "This help"],
    ],
  ],
  [
    "Agents",
    [
      ["j / k", "Next / previous waiting agent"],
      ["a / d", "Approve / deny"],
      ["r", "Reply"],
      ["m", "Mark done"],
      ["Enter", "Open the agent"],
    ],
  ],
  [
    "Workspace",
    [
      ["[ / ]", "Previous / next tab"],
      ["Alt 1–9", "Tab by number"],
      ["Alt Shift ← / →", "Move the tab left / right"],
      ["Ctrl . h j k l", "Pane to the left, below, above, right"],
      ["Ctrl . s / S", "Open in a split to the right / below"],
      ["Ctrl . r", "Rotate the split"],
      ["Ctrl . M", "Maximize or restore the pane"],
      ["Ctrl . !", "Move the pane to its own tab"],
      ["c / t", "New Claude / terminal"],
      ["v", "Chat or terminal for an agent"],
      ["r", "Write in the chat's reply box"],
      ["m", "Mark the agent done"],
      ["\\", "Hide or show the side panel"],
    ],
  ],
  [
    "GitLab",
    [
      ["1 / 2 / 3 / 4", "To-Do / to review / my MRs / issues"],
      ["x", "Mark the to-do done"],
      ["j / k", "Next / previous"],
      ["/", "Filter"],
      ["c / t", "Open the MR in a workspace with Claude / a terminal"],
      ["d / l / p", "Changes / commits / pipeline"],
      ["[ / ]", "Previous / next file"],
      ["Click , Shift Click", "Select lines in a diff"],
      ["a / c", "Ask Claude / comment on them"],
      ["s", "Unified or side by side"],
      ["Esc", "Clear the selection, then back"],
      ["o", "Open in GitLab"],
      ["Shift r", "Fetch again"],
      ["b", "Hide or show the list"],
      ["\\", "Pair review: Claude next to the MR"],
    ],
  ],
];

/** Replay a key outside the terminal, where the app's own shortcuts listen. */
export function forward(e: { key: string; code?: string; shiftKey?: boolean; altKey?: boolean }) {
  const { key, code, shiftKey, altKey } = e;
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key, code, shiftKey, altKey, bubbles: true, cancelable: true }));
}

export const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock"]);
export const isPrefixKey = (e: KeyboardEvent) => e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && e.key === ".";

type PrefixItem = { key: string; shift?: boolean; label: string };

const PREFIX_ROOT: [string, PrefixItem[]][] = [
  [
    "Window",
    [
      { key: "c", label: "New Claude" },
      { key: "t", label: "New terminal" },
      { key: "[", label: "Previous tab" },
      { key: "]", label: "Next tab" },
      { key: "v", label: "Chat or terminal" },
      { key: "m", label: "Mark the agent done" },
      { key: "\\", label: "Side panel" },
      { key: "f", label: "Find a file" },
    ],
  ],
  [
    "App",
    [
      { key: "w", label: "Next agent that needs you" },
      { key: "n", label: "New agent with a task" },
      { key: "C", shift: true, label: "New chat" },
      { key: "o", label: "Open a workspace" },
      { key: "g", label: "Go to…" },
      { key: "z", label: "Focus mode" },
      { key: "|", label: "Sidebar" },
      { key: "?", label: "All shortcuts" },
    ],
  ],
];

const PREFIX_G: [string, PrefixItem[]][] = [
  [
    "Go to",
    [
      { key: "a", label: "Agents" },
      { key: "i", label: "Insights" },
      { key: "l", label: "GitLab" },
    ],
  ],
];

/** Run a key typed after the prefix. "g" starts a chord, so the prefix stays armed for its second key. */
export function pressPrefixed(key: string, shiftKey = false) {
  const chord = prefix();
  const startsChord = key === "g" && chord === "";
  setPrefix(startsChord ? "g" : null);
  const pane = chord === "" ? paneCommands()?.[key] : undefined;
  if (pane) return pane.run();
  // The g goes out with the chord's second key: sent twice, the second g cancels the chord.
  if (key === "Escape" || startsChord) return;
  if (chord === "g") forward({ key: "g" });
  forward({ key, shiftKey });
}

export function PrefixMenu() {
  const label = (it: PrefixItem) => (it.shift ? `Shift ${it.key.toLowerCase()}` : it.key);
  // A split tab on screen adds its pane keys. The arrows do the same as h j k l.
  const groups = (): [string, PrefixItem[]][] => {
    if (prefix() === "g") return PREFIX_G;
    const pane = paneCommands();
    if (!pane) return PREFIX_ROOT;
    const items = Object.entries(pane)
      .filter(([k]) => k.length === 1)
      .map(([key, c]) => ({ key, shift: /^[A-Z]$/.test(key), label: c.label }));
    return [...PREFIX_ROOT, ["Split", items]];
  };
  return (
    <Show when={prefix() !== null}>
      <div class="fixed inset-0 z-50 grid place-items-center bg-black/20 px-4 animate-fade-in" onMouseDown={(e) => e.target === e.currentTarget && setPrefix(null)} data-prefix-menu>
        <div class="w-full max-w-lg rounded-xl border border-accent bg-raised p-5 shadow-float animate-pop-in">
          <div class="mb-3 flex items-center gap-2 text-sm text-fg-2">
            <span class="font-semibold text-fg">{prefix() === "g" ? "Go to" : "Prefix"}</span>
            <span>press a key</span>
            <span class="ml-auto flex items-center gap-1"><Kbd>esc</Kbd> cancels</span>
          </div>
          <div class={cls("grid gap-5", prefix() === "" && "sm:grid-cols-2")}>
            <For each={groups()}>
              {([group, items]) => (
                <section>
                  <SectionTitle class="mb-1.5">{group}</SectionTitle>
                  <div class="flex flex-col">
                    <For each={items}>
                      {(it) => (
                        <button class="flex items-center gap-3 rounded-lg px-2 py-1.5 text-left text-sm text-fg-2 hover:bg-hover hover:text-fg" onMouseDown={(e) => e.preventDefault()} onClick={() => pressPrefixed(it.key, it.shift)}>
                          <span class="w-14 shrink-0"><Kbd>{label(it)}</Kbd></span>
                          {it.label}
                        </button>
                      )}
                    </For>
                  </div>
                </section>
              )}
            </For>
          </div>
        </div>
      </div>
    </Show>
  );
}

export function Help() {
  return (
    <Show when={helpOpen()}>
      <div class="fixed inset-0 z-50 grid place-items-center bg-black/30 px-4 backdrop-blur-[2px] animate-fade-in" onMouseDown={(e) => e.target === e.currentTarget && setHelpOpen(false)}>
        <div class="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-line-strong bg-raised p-6 shadow-float animate-pop-in" onKeyDown={(e) => e.key === "Escape" && setHelpOpen(false)}>
          <div class="mb-4 flex items-center">
            <h2 class="text-lg font-semibold text-fg">Keyboard shortcuts</h2>
            <IconButton label="Close" class="ml-auto" onClick={() => setHelpOpen(false)} ref={(el) => queueMicrotask(() => el.focus())}>
              <X size={16} />
            </IconButton>
          </div>
          <div class="grid gap-6 sm:grid-cols-2">
            <For each={KEYS}>
              {([group, keys]) => (
                <section>
                  <SectionTitle class="mb-2">{group}</SectionTitle>
                  <div class="flex flex-col gap-2">
                    <For each={keys}>
                      {([k, label]) => (
                        <div class="flex items-center justify-between gap-3 text-sm">
                          <span class="text-fg-2">{label}</span>
                          <span class="flex shrink-0 gap-0.5">
                            <Kbd>{k}</Kbd>
                          </span>
                        </div>
                      )}
                    </For>
                  </div>
                </section>
              )}
            </For>
          </div>
          <Show when={desktop}>
            <DesktopKeys />
          </Show>
        </div>
      </div>
    </Show>
  );
}

/** Every command of the desktop keymap, with the name keybindings.json uses for it. */
function DesktopKeys() {
  const groups = [...new Set(Object.values(COMMANDS).map((c) => c.group))];
  return (
    <div class="mt-6 border-t border-line pt-5">
      <h3 class="text-md font-semibold text-fg">In the app</h3>
      <p class="mb-4 mt-1 text-sm text-fg-3">
        These work everywhere, also in terminals. To change them, pick <span class="font-mono">jugglr → Keyboard Shortcuts…</span> in the
        menu bar.
      </p>
      <div class="grid gap-6 sm:grid-cols-2">
        <For each={groups}>
          {(group) => (
            <section>
              <SectionTitle class="mb-2">{group}</SectionTitle>
              <div class="flex flex-col gap-2">
                <For each={Object.entries(COMMANDS).filter(([, c]) => c.group === group)}>
                  {([id, c]) => (
                    <div class="flex items-center justify-between gap-3 text-sm">
                      <span class="min-w-0">
                        <span class="text-fg-2">{c.label}</span>
                        <span class="ml-2 font-mono text-xs text-fg-3">{id}</span>
                      </span>
                      <span class="flex shrink-0 gap-1">
                        <For each={keysFor(id)} fallback={<span class="text-fg-3">—</span>}>
                          {(k) => <span class="inline-flex gap-0.5">{keyCaps(k).map((c) => <Kbd>{c}</Kbd>)}</span>}
                        </For>
                      </span>
                    </div>
                  )}
                </For>
              </div>
            </section>
          )}
        </For>
      </div>
    </div>
  );
}
