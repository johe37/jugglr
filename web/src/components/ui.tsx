import { ErrorBoundary, For, Show, createEffect, createSignal, on, onCleanup, splitProps, type JSX } from "solid-js";
import { Dynamic, Portal } from "solid-js/web";
import type { Status, Win } from "../api";
import { STATUS, age, cls, errorText, keyParts, keyText, tokens } from "../util";
import { now } from "../store";
import type { Collapse, Resizable } from "../layout";
import { Bot, Chevron, ChevronDown, Code, Terminal } from "./icons";

export function kindIcon(w: Win, size = 14) {
  switch (w.kind) {
    case "agent":
      return <Bot size={size} />;
    case "editor":
      return <Code size={size} />;
    default:
      return <Terminal size={size} />;
  }
}

export function StatusDot(p: { status: Status | null; size?: number; class?: string }) {
  const meta = () => (p.status ? STATUS[p.status] : null);
  const size = () => p.size ?? 8;
  // An agent that starts to wait pulses twice, so the change catches the eye. Not on the first render.
  const [ping, setPing] = createSignal(false);
  createEffect(on(() => p.status, (s, prev) => s === "waiting" && prev !== undefined && prev !== "waiting" && setPing(true)));
  return (
    <Show
      when={p.status !== "working"}
      fallback={
        <span class={cls("inline-flex shrink-0", p.class)} style={{ color: STATUS.working.color }} title={STATUS.working.label}>
          {/* A thin ring reads smaller than a filled dot of the same size. */}
          <Spinner size={size() + 3} />
        </span>
      }
    >
      <span
        class={cls("inline-block shrink-0 rounded-full", p.class)}
        style={{
          width: `${size()}px`,
          height: `${size()}px`,
          background: meta()?.color ?? "transparent",
          color: meta()?.color,
          border: p.status ? undefined : "1.5px solid var(--line-strong)",
          animation: ping() ? "pulse-dot 1.6s ease-in-out 2" : undefined,
        }}
        onAnimationEnd={() => setPing(false)}
        title={meta()?.label}
      />
    </Show>
  );
}

/** A window's leading icon: an agent shows its status in the icon's place, like a browser tab's spinner. */
export function WindowIcon(p: { status?: Status; icon: JSX.Element; size: number; active?: boolean }) {
  return (
    <Show when={p.status} fallback={<span class={cls("grid shrink-0 place-items-center", p.active ? "text-accent" : "text-fg-3")}>{p.icon}</span>}>
      {(s) => (
        <span class="grid shrink-0 place-items-center" style={{ width: `${p.size}px`, height: `${p.size}px` }}>
          <StatusDot status={s()} size={Math.round(p.size / 2)} />
        </span>
      )}
    </Show>
  );
}

export function StatusPill(p: { status: Status; class?: string; title?: string }) {
  return (
    <span
      title={p.title || undefined}
      class={cls("inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium", p.class)}
      style={{ background: STATUS[p.status].soft, color: STATUS[p.status].color }}
    >
      <StatusDot status={p.status} size={6} />
      {STATUS[p.status].label}
    </span>
  );
}

type BtnProps = JSX.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger" | "approve";
  size?: "sm" | "md";
  loading?: boolean;
  kbd?: string;
};

export function Button(props: BtnProps) {
  const [p, rest] = splitProps(props, ["variant", "size", "loading", "kbd", "class", "children", "disabled"]);
  const v = () => p.variant ?? "secondary";
  // A faded solid color reads as broken; a disabled solid button turns neutral instead.
  const muted = () => p.disabled && !p.loading && (v() === "primary" || v() === "approve");
  return (
    <button
      {...rest}
      disabled={p.disabled || p.loading}
      class={cls(
        "relative inline-flex select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-lg font-medium transition-[background,color,box-shadow,transform] duration-100 active:scale-[0.97] disabled:pointer-events-none",
        !muted() && "disabled:opacity-50",
        (p.size ?? "md") === "md" ? "h-8 px-3 text-base" : "h-7 px-2.5 text-sm",
        muted() && "bg-hover text-fg-3",
        !muted() && v() === "primary" && "bg-accent text-accent-fg shadow-soft hover:brightness-110",
        !muted() && v() === "approve" && "bg-idle text-white shadow-soft hover:brightness-110 dark:text-[#06140c]",
        v() === "secondary" && "border border-line-strong bg-raised text-fg hover:bg-hover",
        v() === "ghost" && "text-fg-2 hover:bg-hover hover:text-fg",
        v() === "danger" && "border border-line-strong bg-raised text-danger hover:bg-danger-soft",
        p.class,
      )}
    >
      <Show when={p.loading}>
        <span class="absolute inset-0 grid place-items-center">
          <Spinner />
        </span>
      </Show>
      <span class={cls("inline-flex items-center gap-1.5", p.loading && "invisible")}>
        {p.children}
        <Show when={p.kbd}>
          <Kbd class="ml-1 opacity-80">{p.kbd!}</Kbd>
        </Show>
      </span>
    </button>
  );
}

export function IconButton(props: JSX.ButtonHTMLAttributes<HTMLButtonElement> & { label: string; active?: boolean }) {
  const [p, rest] = splitProps(props, ["label", "class", "children", "active"]);
  return (
    <button
      {...rest}
      aria-label={p.label}
      title={p.label}
      class={cls(
        "inline-grid size-8 shrink-0 place-items-center rounded-lg text-fg-2 transition-colors hover:bg-hover hover:text-fg",
        p.active && "bg-hover text-fg",
        p.class,
      )}
    >
      {p.children}
    </button>
  );
}

export function Spinner(p: { size?: number }) {
  return (
    <svg width={p.size ?? 14} height={p.size ?? 14} viewBox="0 0 24 24" class="animate-spin" aria-hidden="true">
      <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-opacity="0.2" stroke-width="3" />
      <path d="M21 12a9 9 0 0 0-9-9" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" />
    </svg>
  );
}

/** The small title above a group of items. With onToggle, a click folds the group. */
export function SectionTitle(p: {
  children: JSX.Element;
  count?: number;
  open?: boolean;
  onToggle?: () => void;
  as?: "h2" | "h3" | "div" | "span";
  class?: string;
}) {
  const content = () => (
    <>
      {p.children}
      <Show when={p.count != null}>
        <span class="ml-1 tabular-nums">{p.count}</span>
      </Show>
    </>
  );
  return (
    <Dynamic component={p.as ?? "h3"} class={cls("text-sm font-medium text-fg-3", p.class)}>
      <Show when={p.onToggle} fallback={content()}>
        <button class="group/title flex w-full items-center gap-1 hover:text-fg-2" onClick={() => p.onToggle?.()} aria-expanded={!!p.open}>
          {content()}
          <ChevronDown size={12} class={cls("transition-[transform,opacity]", p.open ? "opacity-0 group-hover/title:opacity-100 group-focus-visible/title:opacity-100" : "-rotate-90")} />
        </button>
      </Show>
    </Dynamic>
  );
}

/** How full an agent's context window is, in tokens. */
export function ContextMeter(p: { used: number; limit: number; short?: boolean; class?: string }) {
  const share = () => Math.min(1, p.used / p.limit);
  const tone = () => (share() >= 0.9 ? "var(--danger)" : share() >= 0.7 ? "var(--waiting)" : "var(--fg-3)");
  return (
    <span class={cls("inline-flex items-center gap-1.5 tabular-nums", p.class)} title={`${p.used.toLocaleString()} of ${p.limit.toLocaleString()} tokens in the context window`}>
      <span class="relative h-1.5 w-12 overflow-hidden rounded-full bg-hover">
        <span class="absolute inset-y-0 left-0 rounded-full" style={{ width: `${Math.max(share() * 100, 3)}%`, background: tone() }} />
      </span>
      <span style={{ color: share() >= 0.7 ? tone() : undefined }}>
        {tokens(p.used)}
        <Show when={!p.short}> / {tokens(p.limit)}</Show>
      </span>
    </span>
  );
}

/** Time since ts (Unix seconds), with the exact time as a tooltip. */
export function Ago(p: { ts: number; suffix?: boolean; class?: string }) {
  const date = () => new Date(p.ts * 1000);
  return (
    <time datetime={date().toISOString()} title={date().toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })} class={p.class}>
      {age(p.ts, now())}
      {p.suffix ? " ago" : ""}
    </time>
  );
}

/** A shortcut, one key cap per key, written as in keyParts: "Mod k", "Shift c", "j / k". */
export function Kbd(p: { children: string; class?: string }) {
  return (
    <span class={cls("inline-flex items-center gap-0.5", p.class)} title={keyText(p.children, "words")}>
      <For each={keyParts(p.children)}>{(k) => ("key" in k ? <span class="kbd">{k.key}</span> : <span class="px-0.5 text-fg-3">{k.text}</span>)}</For>
    </span>
  );
}

export function Badge(p: { children: JSX.Element; tone?: "neutral" | "accent" | "waiting" | "danger" | "add"; class?: string; title?: string }) {
  const tone = () => p.tone ?? "neutral";
  return (
    <span
      title={p.title}
      class={cls(
        "inline-flex h-5 items-center gap-1 rounded-md px-1.5 text-xs font-medium tabular-nums",
        tone() === "neutral" && "bg-hover text-fg-2",
        tone() === "accent" && "bg-accent-soft text-accent",
        tone() === "waiting" && "bg-waiting-soft text-waiting",
        tone() === "danger" && "bg-danger-soft text-danger",
        tone() === "add" && "bg-add-soft text-add",
        p.class,
      )}
    >
      {p.children}
    </span>
  );
}

export function Empty(p: { icon: JSX.Element; image?: string; title: string; children?: JSX.Element; class?: string }) {
  return (
    <div class={cls("flex flex-col items-center justify-center px-6 py-16 text-center animate-fade-in", p.class)}>
      <Show when={p.image} fallback={<div class="mb-4 grid size-12 place-items-center rounded-xl border border-line bg-panel text-fg-3 shadow-soft">{p.icon}</div>}>
        <img src={p.image} alt="" class="mb-3 size-24" />
      </Show>
      <div class="text-lg font-semibold text-fg">{p.title}</div>
      <div class="mt-1 max-w-sm text-fg-2">{p.children}</div>
    </div>
  );
}

/** A tooltip-free hint: the label and its key, for menus and buttons. */
export function Hint(p: { label: string; keys?: string[] }) {
  return (
    <span class="inline-flex items-center gap-1.5">
      {p.label}
      <Show when={p.keys}>
        {p.keys!.map((k) => (
          <Kbd>{k}</Kbd>
        ))}
      </Show>
    </span>
  );
}

export interface MenuItem {
  label: string;
  icon?: JSX.Element;
  hint?: string;
  danger?: boolean;
  /** A heading above the item, to start a group of items. */
  section?: string;
  /** The click, for its modifier keys. */
  run: (e?: MouseEvent) => void;
}

/** A button that opens a small menu. The menu is fixed to the screen, so a scrolling parent never cuts it off. */
/** With text, the button shows it next to the icon, styled like a Button of that variant. */
export function MenuButton(p: {
  label: string;
  icon: JSX.Element;
  items: MenuItem[];
  align?: "left" | "right";
  class?: string;
  size?: "sm" | "md";
  text?: JSX.Element;
  variant?: "primary" | "secondary";
  disabled?: boolean;
  /** The click that opens the menu, for its modifier keys. */
  onOpen?: (e: MouseEvent) => void;
  /** Gets a function that opens the menu from a shortcut key. Escape then gives the focus back to where it was. */
  control?: (open: (e: MouseEvent) => void) => void;
}) {
  const [pos, setPos] = createSignal<{ top: number; left?: number; right?: number } | null>(null);
  let btn!: HTMLButtonElement;
  let menu: HTMLDivElement | undefined;
  let back: HTMLElement | null = null;
  const close = () => ((back = null), setPos(null));
  const place = (r: DOMRect) => setPos(p.align === "right" ? { top: r.bottom + 4, right: window.innerWidth - r.right } : { top: r.bottom + 4, left: r.left });
  const open = () => {
    place(btn.getBoundingClientRect());
    queueMicrotask(() => {
      // A button that shows only while its menu is open had no place before.
      const r = btn.getBoundingClientRect();
      place(r);
      // A left-aligned menu near the right edge would run off the screen.
      if (menu && p.align !== "right" && menu.getBoundingClientRect().right > window.innerWidth - 8)
        setPos({ top: r.bottom + 4, right: Math.max(8, window.innerWidth - r.right) });
      // Near the bottom edge, as under a prompt box, the menu opens upwards.
      const h = menu?.getBoundingClientRect().height ?? 0;
      if (menu && r.bottom + 4 + h > window.innerHeight - 8 && r.top - 4 - h >= 8) setPos((at) => at && { ...at, top: r.top - 4 - h });
      menu?.querySelector<HTMLButtonElement>("button")?.focus({ focusVisible: false } as FocusOptions);
    });
  };
  p.control?.((e) => {
    if (pos()) return;
    p.onOpen?.(e);
    open();
    back = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  });
  const outside = (e: MouseEvent) => {
    const t = e.target as Node;
    if (pos() && !menu?.contains(t) && !btn.contains(t)) close();
  };
  document.addEventListener("mousedown", outside);
  window.addEventListener("resize", close);
  onCleanup(() => {
    document.removeEventListener("mousedown", outside);
    window.removeEventListener("resize", close);
  });
  const move = (e: KeyboardEvent) => {
    const items = [...(menu?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowDown") items[(i + 1) % items.length]?.focus();
    else if (e.key === "ArrowUp") items[(i - 1 + items.length) % items.length]?.focus();
    else if (e.key === "Escape" || e.key === "Tab") {
      const to = back ?? btn;
      close();
      to.focus();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <>
      <button
        ref={btn}
        aria-label={p.label}
        title={p.label}
        aria-haspopup="menu"
        aria-expanded={!!pos()}
        disabled={p.disabled}
        onClick={(e) => (pos() ? close() : (p.onOpen?.(e), open()))}
        class={cls(
          "shrink-0 rounded-lg transition-[background,color,filter] disabled:pointer-events-none disabled:opacity-50",
          p.text !== undefined
            ? cls("inline-flex items-center gap-1.5 whitespace-nowrap font-medium", (p.size ?? "md") === "md" ? "h-8 px-3 text-base" : "h-7 px-2.5 text-sm")
            : cls("inline-grid place-items-center", (p.size ?? "md") === "md" ? "size-8" : "size-7"),
          p.variant === "primary"
            ? "bg-accent text-accent-fg shadow-soft hover:brightness-110"
            : p.variant === "secondary"
              ? "border border-line-strong bg-raised text-fg hover:bg-hover"
              : cls("text-fg-2 hover:bg-hover hover:text-fg", pos() && "bg-hover text-fg"),
          p.class,
        )}
      >
        {p.icon}
        {p.text}
      </button>
      <Show when={pos()}>
        {(at) => (
          <Portal>
            <div
              ref={menu}
              role="menu"
              onKeyDown={move}
              class="fixed z-[60] min-w-[12rem] rounded-xl border border-line-strong bg-raised p-1 shadow-float animate-pop-in"
              style={{ top: `${at().top}px`, left: at().left != null ? `${at().left}px` : undefined, right: at().right != null ? `${at().right}px` : undefined }}
            >
              <For each={p.items}>
                {(it) => (
                  <>
                  <Show when={it.section}>
                    <div class="px-2.5 pb-1 pt-2 text-xs font-medium text-fg-3">{it.section}</div>
                  </Show>
                  <button
                    role="menuitem"
                    class={cls(
                      "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-base outline-none hover:bg-hover focus:bg-hover",
                      it.danger ? "text-danger" : "text-fg",
                    )}
                    onClick={(e) => {
                      close();
                      it.run(e);
                    }}
                  >
                    <Show when={it.icon}>
                      <span class={cls("grid w-4 place-items-center", !it.danger && "text-fg-3")}>{it.icon}</span>
                    </Show>
                    <span class="flex-1">{it.label}</span>
                    <Show when={it.hint}>
                      <Kbd>{it.hint!}</Kbd>
                    </Show>
                  </button>
                  </>
                )}
              </For>
            </div>
          </Portal>
        )}
      </Show>
    </>
  );
}

/**
 * A drag handle on the edge of a column. side is the edge it sits on.
 * The parent must be positioned. Arrow keys resize too; a double-click resets.
 */
export function Resizer(p: { size: Resizable; side: "left" | "right"; label: string; class?: string; fold?: Collapse }) {
  const dir = () => (p.side === "right" ? 1 : -1);
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={p.label}
      aria-valuenow={p.size.width()}
      tabIndex={0}
      title="Drag to resize. Double-click to reset."
      onPointerDown={(e) => p.size.start(e, dir(), p.fold)}
      onDblClick={() => p.size.reset()}
      onKeyDown={(e) => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        e.stopPropagation();
        p.size.set(p.size.width() + (e.key === "ArrowRight" ? 16 : -16) * dir());
      }}
      class={cls(
        "absolute inset-y-0 z-10 w-[5px] cursor-col-resize transition-colors hover:bg-accent/40 focus-visible:bg-accent/40 focus-visible:outline-none",
        p.side === "right" ? "-right-[3px]" : "-left-[3px]",
        p.size.resizing() && "bg-accent/40",
        p.class,
      )}
    />
  );
}

/** A count in the corner of a rail icon. */
export function RailBadge(p: { count?: number; tone?: "waiting" | "danger" }) {
  return (
    <Show when={p.count}>
      <span
        class={cls(
          "pointer-events-none absolute -right-1 -top-1 h-4 min-w-4 rounded-full px-1 text-center text-[10px] font-semibold leading-4 tabular-nums ring-2 ring-panel",
          p.tone === "waiting" ? "bg-waiting text-waiting-fg" : p.tone === "danger" ? "bg-danger text-white" : "bg-hover text-fg-2",
        )}
      >
        {p.count}
      </span>
    </Show>
  );
}

export const railItem = (on: boolean) =>
  cls("relative grid size-9 shrink-0 place-items-center rounded-lg transition-colors", on ? "bg-hover text-fg" : "text-fg-3 hover:bg-hover/70 hover:text-fg");

/** The bar at a rail's outer edge that marks the current item, as in VS Code. */
export const RailMark = (p: { on: boolean; side: "left" | "right" }) => (
  <Show when={p.on}>
    <span class={cls("absolute top-1.5 bottom-1.5 w-0.5 rounded-full bg-fg", p.side === "left" ? "-left-1.5" : "-right-1.5")} />
  </Show>
);

/** A thin strip in place of a hidden column; a click brings the column back. */
export function Edge(p: { label: string; side: "left" | "right"; onClick: () => void }) {
  return (
    <button
      aria-label={p.label}
      title={p.label}
      onClick={p.onClick}
      class={cls(
        "group grid h-full w-3 shrink-0 place-items-center border-line bg-panel text-fg-3 transition-colors hover:bg-hover hover:text-fg",
        p.side === "left" ? "border-r" : "border-l",
      )}
    >
      <Chevron size={11} class={cls("opacity-0 transition-opacity group-hover:opacity-100", p.side === "right" && "rotate-180")} />
    </button>
  );
}

export function Card(p: { title: string; hint?: string; right?: JSX.Element; children: JSX.Element; class?: string }) {
  return (
    <section class={cls("min-w-0 rounded-xl border border-line bg-panel p-4 sm:p-5", p.class)}>
      <header class="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2">
        <div class="mr-auto min-w-0">
          <h2 class="text-md font-semibold text-fg">{p.title}</h2>
          <Show when={p.hint}>
            <p class="mt-0.5 text-sm text-fg-3">{p.hint}</p>
          </Show>
        </div>
        {p.right}
      </header>
      {p.children}
    </section>
  );
}

/** A part of a page with its own heading, such as the host or the agents on Insights. */
export function PageSection(p: { icon: JSX.Element; title: string; hint: string; right?: JSX.Element; children: JSX.Element }) {
  return (
    <section class="flex min-w-0 flex-col gap-4">
      <header class="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line pb-3">
        <div class="mr-auto flex min-w-0 items-center gap-3">
          <span class="grid size-8 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent">{p.icon}</span>
          <div class="min-w-0">
            <h2 class="text-lg font-semibold text-fg">{p.title}</h2>
            <p class="text-sm text-fg-3">{p.hint}</p>
          </div>
        </div>
        {p.right}
      </header>
      {p.children}
    </section>
  );
}

/** Keeps an error in one part, such as one that needs glci or glab, from taking down the whole view. */
export function Guard(p: { what: string; children: JSX.Element }) {
  return (
    <ErrorBoundary
      fallback={(err, reset) => {
        console.error(err);
        return (
          <div class="m-3 flex flex-col gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
            <div class="font-medium">{p.what} broke.</div>
            <pre class="max-h-40 overflow-auto whitespace-pre-wrap font-mono text-xs">{err instanceof Error ? err.message : errorText(err)}</pre>
            <Button size="sm" variant="ghost" class="self-start" onClick={reset}>
              Try again
            </Button>
          </div>
        );
      }}
    >
      {p.children}
    </ErrorBoundary>
  );
}

export function Toggle(p: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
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
