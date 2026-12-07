import { For, Show, createEffect, createMemo, createSignal, on } from "solid-js";
import { getJSON, type Agent } from "../api";
import { act, draft, forgetSent, markSent, setDraft, toast } from "../store";
import { MODELS, basename, cls, fuzzy, modelName } from "../util";
import { heard, listening, toggleVoice, voiceAgent, voiceSupported } from "../voice";
import { ImagePlus, Mic, Send } from "./icons";
import { Spinner } from "./ui";

type Command = { name: string; description: string; kind: "builtin" | "command" | "skill"; source: string };
type Completions = { commands: Command[]; files: string[] };
type Token = { kind: "/" | "@"; start: number; query: string };
/** A directory goes on completing into itself; a file ends the word. */
type Item = { value: string; label: string; detail: string; dir?: boolean; send?: boolean; fill?: boolean };
type Entries = { dir: string; entries: { name: string; dir: boolean }[] };

const lists = new Map<string, { at: number; data: Promise<Completions> }>();
function completions(agent: string): Promise<Completions> {
  const c = lists.get(agent);
  if (c && Date.now() - c.at < 30_000) return c.data;
  const data = getJSON<Completions>(`/api/complete?agent=${encodeURIComponent(agent)}`).catch(() => ({ commands: [], files: [] }));
  lists.set(agent, { at: Date.now(), data });
  return data;
}

const dirs = new Map<string, { at: number; data: Promise<Entries> }>();
function entries(agent: string, dir: string): Promise<Entries> {
  const k = `${agent}\n${dir}`;
  const c = dirs.get(k);
  if (c && Date.now() - c.at < 10_000) return c.data;
  const data = getJSON<{ entries: Entries["entries"] }>(`/api/complete/dir?agent=${encodeURIComponent(agent)}&dir=${encodeURIComponent(dir)}`)
    .then((r) => ({ dir, entries: r.entries }))
    .catch(() => ({ dir, entries: [] }));
  dirs.set(k, { at: Date.now(), data });
  return data;
}

/** `@~/…`, `@/…` and `@../…` browse the disk one directory at a time; other `@` words search the repo. */
function pathParts(query: string): { dir: string; name: string } | null {
  if (query === "~") return { dir: "~/", name: "" };
  if (!/^(~\/|\/|\.\.?\/)/.test(query)) return null;
  const i = query.lastIndexOf("/");
  return { dir: query.slice(0, i + 1), name: query.slice(i + 1) };
}

function browse(name: string, list: Entries): Item[] {
  const shown = list.entries.filter((e) => name.startsWith(".") || !e.name.startsWith("."));
  const scored = shown.flatMap((e) => {
    const m = fuzzy(name, e.name);
    return m ? [[m.score, e] as const] : [];
  });
  if (name) scored.sort((a, b) => b[0] - a[0]);
  return scored.slice(0, MAX_ITEMS).map(([, e]) => ({ value: `@${list.dir}${e.name}${e.dir ? "/" : ""}`, label: e.dir ? `${e.name}/` : e.name, detail: "", dir: e.dir }));
}

/** The word at the caret, when it asks for a completion. Claude Code only reads a slash command at the start of the prompt. */
function tokenAt(text: string, caret: number): Token | null {
  const m = /(^|\s)([/@])(\S*)$/.exec(text.slice(0, caret));
  if (!m) return null;
  const start = m.index + m[1].length;
  if (m[2] === "/" && text.slice(0, start).trim()) return null;
  return { kind: m[2] as "/" | "@", start, query: m[3] };
}

const MAX_ITEMS = 50;

function rank(tok: Token, data: Completions): Item[] {
  if (tok.kind === "/") {
    const scored = data.commands.flatMap((c) => {
      const m = fuzzy(tok.query, c.name);
      return m ? [[m.score, { value: `/${c.name}`, label: `/${c.name}`, detail: c.description }] as const] : [];
    });
    if (tok.query) scored.sort((a, b) => b[0] - a[0]);
    return scored.slice(0, MAX_ITEMS).map(([, it]) => it);
  }
  if (!tok.query) return data.files.slice(0, MAX_ITEMS).map((f) => ({ value: `@${f}`, label: basename(f), detail: f }));
  const scored: [number, string][] = [];
  for (const f of data.files) {
    const m = fuzzy(tok.query, f);
    if (m) scored.push([m.score, f]);
  }
  scored.sort((a, b) => b[0] - a[0]);
  return scored.slice(0, MAX_ITEMS).map(([, f]) => ({ value: `@${f}`, label: basename(f), detail: f }));
}

// Unsent text outlives the box, so leaving a view does not throw it away.
const drafts = new Map<string, string>();
function loadDraft(agent: string): string {
  const d = drafts.get(agent);
  if (d !== undefined) return d;
  try {
    return sessionStorage.getItem(`reply:${agent}`) ?? "";
  } catch {
    return "";
  }
}
function saveDraft(agent: string, text: string) {
  if (text) drafts.set(agent, text);
  else drafts.delete(agent);
  try {
    if (text) sessionStorage.setItem(`reply:${agent}`, text);
    else sessionStorage.removeItem(`reply:${agent}`);
  } catch {
    /* storage can be blocked */
  }
}

// Prompts to one agent go one at a time and in order: the hub pastes each one and presses Enter,
// which takes a moment, and a prompt sent meanwhile must wait instead of being dropped.
const chains = new Map<string, Promise<unknown>>();
const [inFlight, setInFlight] = createSignal<Record<string, number>>({});
let sendNo = 0;
function sendInOrder(agent: string, text: string) {
  const count = (d: number) => setInFlight((m) => ({ ...m, [agent]: (m[agent] ?? 0) + d }));
  count(1);
  const key = `reply:${agent}:${++sendNo}`;
  const r = (chains.get(agent) ?? Promise.resolve()).then(() => act({ type: "reply", agent, text }, { key }));
  const done = r.finally(() => count(-1)).catch(() => {});
  chains.set(agent, done);
  void done.then(() => chains.get(agent) === done && chains.delete(agent));
  return r;
}

async function upload(file: File): Promise<string> {
  const r = await fetch("/api/upload", { method: "POST", headers: { "Content-Type": file.type, "x-jugglr": "1" }, body: file });
  if (!r.ok) throw new Error(await r.text());
  return ((await r.json()) as { path: string }).path;
}

/** A message to the agent: Enter sends it, as if typed in its terminal, Shift+Enter adds a line. / completes commands, @ completes files. */
export function Reply(p: { agent: Agent; placeholder?: string; ref?: (el: HTMLTextAreaElement) => void; autofocus?: boolean; class?: string }) {
  const [text, setTextNow] = createSignal(loadDraft(p.agent.key));
  const setText = (v: string) => {
    setTextNow(v);
    saveDraft(p.agent.key, v);
  };
  let area!: HTMLTextAreaElement;
  let picker: HTMLDivElement | undefined;
  let fileInput!: HTMLInputElement;
  const sending = () => (inFlight()[p.agent.key] ?? 0) > 0;
  const fit = () => {
    // Hold the box height while measuring: a collapsed box lets the chat above clamp its scroll and jump.
    const box = area.parentElement!;
    box.style.minHeight = `${box.offsetHeight}px`;
    area.style.height = "auto";
    area.style.height = `${Math.min(area.scrollHeight, 160)}px`;
    box.style.minHeight = "";
  };
  // on() with defer gives no previous key on the first change, so keep it here.
  let shownKey = p.agent.key;
  createEffect(
    on(
      () => p.agent.key,
      (k) => {
        const prev = shownKey;
        shownKey = k;
        // A new agent is keyed by its window until its session starts; keep what was typed meanwhile.
        if (prev.startsWith("window:") && !loadDraft(k)) {
          saveDraft(k, loadDraft(prev));
          saveDraft(prev, "");
        }
        const v = loadDraft(k);
        setTextNow(v);
        area.value = v;
        fit();
      },
      { defer: true },
    ),
  );
  createEffect(() => {
    const d = draft();
    if (!d || d.agent !== p.agent.key || !area) return;
    setDraft(null);
    setText(d.text);
    area.value = d.text;
    fit();
    area.focus();
  });

  const [tok, setTok] = createSignal<Token | null>(null);
  const [data, setData] = createSignal<Completions | null>(null);
  const [listing, setListing] = createSignal<Entries | null>(null);
  const [sel, setSel] = createSignal(0);
  /** A list the box shows in place of completions, for a command Claude Code answers with a menu in its terminal. */
  const [picking, setPicking] = createSignal<"model" | "skills" | null>(null);
  const pick = (what: "model" | "skills") => {
    replace(0, area.value.length, "");
    setTok(null);
    setSel(0);
    setPicking(what);
    if (what !== "skills") return;
    void completions(p.agent.key).then((d) => {
      setData(d);
      if (d.commands.some((c) => c.kind === "skill")) return;
      setPicking(null);
      toast("No skills found for this agent");
    });
  };
  // Escape closes the list until the caret leaves the word.
  let dismissed = -1;
  const check = () => {
    const t = tokenAt(area.value, area.selectionStart);
    if (!t || t.start !== dismissed) dismissed = -1;
    const open = t && dismissed < 0 ? t : null;
    if (open?.query !== tok()?.query || open?.kind !== tok()?.kind) setSel(0);
    setTok(open);
    const path = open?.kind === "@" ? pathParts(open.query) : null;
    if (path) void entries(p.agent.key, path.dir).then((l) => pathParts(tok()?.query ?? "")?.dir === l.dir && setListing(l));
    else if (open) void completions(p.agent.key).then(setData);
  };
  const items = createMemo((): Item[] => {
    if (picking() === "model")
      return MODELS.map((m) => ({ value: `/model ${m.arg}`, label: m.label, detail: modelName(p.agent.model) === m.label ? "current" : `/model ${m.arg}`, send: true }));
    if (picking() === "skills")
      return (data()?.commands ?? [])
        .filter((c) => c.kind === "skill")
        .map((c) => ({ value: `/${c.name}`, label: `/${c.name}`, detail: `${c.source} · ${c.description}`, fill: true }));
    const t = tok();
    if (!t) return [];
    const path = t.kind === "@" ? pathParts(t.query) : null;
    if (path) {
      const l = listing();
      return l?.dir === path.dir ? browse(path.name, l) : [];
    }
    const d = data();
    return d ? rank(t, d) : [];
  });
  createEffect(() => picker?.querySelector(`[data-i="${sel()}"]`)?.scrollIntoView({ block: "nearest" }));

  const replace = (start: number, end: number, insert: string) => {
    const v = area.value;
    const next = v.slice(0, start) + insert + v.slice(end);
    area.value = next;
    setText(next);
    const caret = start + insert.length;
    area.setSelectionRange(caret, caret);
    fit();
  };
  const accept = (it: Item) => {
    if (it.send) {
      setPicking(null);
      void send(it.value);
      return;
    }
    if (it.fill) {
      setPicking(null);
      replace(0, area.value.length, `${it.value} `);
      area.focus();
      return;
    }
    if (it.value === "/model") return pick("model");
    if (it.value === "/skills") return pick("skills");
    const t = tok();
    if (!t) return;
    replace(t.start, area.selectionStart, it.dir ? it.value : `${it.value} `);
    setTok(null);
    area.focus();
    if (it.dir) check();
  };

  const [uploading, setUploading] = createSignal(0);
  const attach = async (files: File[]) => {
    const images = files.filter((f) => f.type.startsWith("image/"));
    if (!images.length) return false;
    setUploading((n) => n + images.length);
    for (const f of images) {
      try {
        const path = await upload(f);
        const at = area.selectionStart;
        const before = area.value.slice(0, at);
        const pad = before && !/\s$/.test(before) ? " " : "";
        replace(at, area.selectionEnd, `${pad}${path} `);
      } catch (e) {
        toast(`Could not attach the image: ${(e as Error).message}`, true);
      } finally {
        setUploading((n) => n - 1);
      }
    }
    area.focus();
    return true;
  };

  const send = async (command?: string) => {
    const t = command ?? text().trim();
    if (!t || uploading()) return;
    if (t === "/model" || t === "/skills") return pick(t === "/model" ? "model" : "skills");
    // Clear the box at once; the text comes back if the agent did not get it.
    const id = markSent(p.agent.key, t);
    setText("");
    area.value = "";
    fit();
    setTok(null);
    const r = await sendInOrder(p.agent.key, t);
    if (!r.ok) {
      forgetSent(p.agent.key, [id]);
      if (!text()) {
        setText(t);
        area.value = t;
        fit();
      }
    }
  };
  const voice = () => voiceAgent() === p.agent.key;
  const onKeyDown = (e: KeyboardEvent & { currentTarget: HTMLTextAreaElement }) => {
    e.stopPropagation();
    const list = items();
    if ((tok() || picking()) && list.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setSel((i) => (i + (e.key === "ArrowDown" ? 1 : list.length - 1)) % list.length);
        return;
      }
      if ((e.key === "Enter" && !e.shiftKey && !e.isComposing) || e.key === "Tab") {
        e.preventDefault();
        accept(list[sel()]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        if (tok()) dismissed = tok()!.start;
        setTok(null);
        setPicking(null);
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void send();
    } else if (e.key === "Escape") {
      e.currentTarget.blur();
    }
  };
  return (
    <div
      class={cls(
        "group relative flex items-end gap-2 rounded-xl border border-line-strong bg-raised px-3 py-1.5 transition-[border-color,box-shadow] focus-within:border-accent/60 focus-within:shadow-[0_0_0_3px_color-mix(in_oklab,var(--accent)_15%,transparent)]",
        p.class,
      )}
      onDragOver={(e) => {
        if (p.agent.reachable && e.dataTransfer?.types.includes("Files")) e.preventDefault();
      }}
      onDrop={(e) => {
        const files = [...(e.dataTransfer?.files ?? [])];
        if (!p.agent.reachable || !files.length) return;
        e.preventDefault();
        void attach(files);
      }}
    >
      <Show when={(tok() || picking()) && items().length}>
        <div
          ref={picker}
          class="absolute inset-x-0 bottom-full z-20 mb-2 max-h-72 overflow-y-auto rounded-xl border border-line-strong bg-raised p-1 shadow-float animate-pop-in"
          role="listbox"
        >
          <For each={items()}>
            {(it, i) => (
              <button
                data-i={i()}
                role="option"
                aria-selected={i() === sel()}
                class={cls("flex w-full min-w-0 items-baseline gap-3 rounded-lg px-2.5 py-1.5 text-left", i() === sel() ? "bg-hover text-fg" : "text-fg-2")}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setSel(i())}
                onClick={() => accept(it)}
              >
                <span class="shrink-0 font-mono text-sm">{it.label}</span>
                <span class="min-w-0 truncate text-xs text-fg-3">{it.detail}</span>
              </button>
            )}
          </For>
        </div>
      </Show>
      <textarea
        data-reply
        ref={(el) => {
          area = el;
          p.ref?.(el);
          if (el.value) queueMicrotask(fit);
          if (p.autofocus) queueMicrotask(() => el.focus());
        }}
        rows={1}
        value={text()}
        disabled={!p.agent.reachable}
        placeholder={!p.agent.reachable ? "This agent cannot get input from here" : voice() ? (listening() ? heard() || "Listening…" : "Voice on: waiting for Claude…") : (p.placeholder ?? `Reply to ${p.agent.name}…`)}
        class="max-h-40 min-h-[26px] flex-1 resize-none bg-transparent py-[3px] text-base text-fg outline-none placeholder:text-fg-3"
        onInput={(e) => {
          setPicking(null);
          setText(e.currentTarget.value);
          fit();
          check();
        }}
        onClick={check}
        onKeyUp={(e) => (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") && check()}
        onBlur={() => (setTok(null), setPicking(null))}
        onPaste={(e) => {
          const files = [...(e.clipboardData?.files ?? [])];
          if (files.some((f) => f.type.startsWith("image/"))) {
            e.preventDefault();
            void attach(files);
          }
        }}
        onKeyDown={onKeyDown}
      />
      <input
        ref={fileInput}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp"
        multiple
        class="hidden"
        onChange={(e) => {
          void attach([...(e.currentTarget.files ?? [])]);
          e.currentTarget.value = "";
        }}
      />
      <button
        class="mb-px grid size-7 shrink-0 place-items-center rounded-lg text-fg-3 transition-all hover:text-fg"
        disabled={!p.agent.reachable || uploading() > 0}
        onClick={() => fileInput.click()}
        aria-label="Attach an image"
        title="Attach an image (or paste or drop one)"
      >
        {uploading() ? <Spinner size={13} /> : <ImagePlus size={14} />}
      </button>
      {voiceSupported && (
        <button
          class={cls(
            "mb-px grid size-7 shrink-0 place-items-center rounded-lg transition-all",
            voice() ? "bg-danger text-accent-fg" : "text-fg-3 hover:text-fg",
            voice() && listening() && "animate-pulse-dot",
          )}
          disabled={!p.agent.reachable}
          onClick={() => toggleVoice(p.agent.key)}
          aria-label={voice() ? "Stop voice chat" : "Voice chat"}
          aria-pressed={voice()}
          title={voice() ? "Stop voice chat" : "Voice chat: talk to Claude, hear the answer"}
        >
          <Mic size={14} />
        </button>
      )}
      <button
        class={cls(
          "mb-px grid size-7 shrink-0 place-items-center rounded-lg transition-all",
          text().trim() ? "bg-accent text-accent-fg hover:brightness-110" : "text-fg-3",
        )}
        disabled={!text().trim() || uploading() > 0}
        onClick={() => send()}
        aria-label="Send"
        title="Send (Enter)"
      >
        {sending() ? <Spinner size={13} /> : <Send size={14} />}
      </button>
    </div>
  );
}
