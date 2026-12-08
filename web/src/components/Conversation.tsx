import { Index, Match, Show, Switch, createEffect, createMemo, createSignal, on, onCleanup, type JSX } from "solid-js";
import { getJSON, type Agent, type ConversationItem } from "../api";
import { act, ask, forgetSent, isBusy, oneLine, sent, tilde } from "../store";
import { MODELS, basename, cls, modelName, toolLine, safeResource } from "../util";
import { EditView, TurnChanges, change, isEdit, keep, type Change, type Owner, type Tool } from "./ChatEdits";
import { Check, ChevronDown, Layers, Juggle, Stop, Trash, Wrench, X } from "./icons";
import { Markdown } from "./Markdown";
import { answerAction, answersOf, questionsOf, type Question } from "../questions";
import { Reply } from "./Reply";
import { ToolDetail } from "./ToolCall";
import { Button, ContextMeter, MenuButton, Spinner } from "./ui";

type Item = ConversationItem & { at?: number };
/** With `full` false the items are only those that changed after the `gen` asked for; `start` is the first one kept. */
type Conv = { items: Item[]; queued?: string[]; truncated?: boolean; missing?: boolean; gen?: number; full?: boolean; start?: number };

/** The items before, with the changed ones put in their place, so unchanged items keep their objects. */
function merge(old: Item[], changed: Item[], start: number): Item[] {
  const byAt = new Map(changed.map((c) => [c.at, c]));
  const out = old.filter((o) => (o.at ?? -1) >= start).map((o) => byAt.get(o.at) ?? o);
  const known = new Set(out.map((o) => o.at));
  for (const c of changed) if (!known.has(c.at)) out.push(c);
  return out.sort((x, y) => (x.at ?? 0) - (y.at ?? 0));
}

const GREETINGS = ["What are we working on?", "Toss me the first ball.", "What should we build?"];

/** Stable per agent, so the greeting does not change while you look at it. */
function greeting(key: string) {
  let h = 0;
  for (const c of key) h = (h * 31 + c.charCodeAt(0)) | 0;
  return GREETINGS[Math.abs(h) % GREETINGS.length];
}

const typing = (el: Element | null) => !!el && (el.matches("input, textarea, select") || (el as HTMLElement).isContentEditable);

type Entry = { kind: "msg"; item: ConversationItem; answer?: boolean } | { kind: "tools"; items: Tool[] } | { kind: "changes"; changes: Change[] } | { kind: "asked"; tool: Tool };

/** "8s", "3m 12s", "1h 4m" between two transcript timestamps. */
function took(from: string, to: string) {
  const s = Math.round((Date.parse(to) - Date.parse(from)) / 1000);
  if (!(s >= 0)) return null;
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

/** The server clips long prompts, so compare their start. */
const same = (a: string, b: string) => oneLine(a).slice(0, 200) === oneLine(b).slice(0, 200);

function todoLine(input: Record<string, unknown>) {
  const todos = Array.isArray(input.todos) ? (input.todos as { status?: string }[]) : [];
  return todos.length ? `${todos.filter((t) => t.status === "completed").length}/${todos.length} done` : "";
}

/** Edits, failed calls and Claude's latest plan show open: they are what you want to see. */
function ToolRow(p: { item: Tool; agent: Owner; plan: boolean }) {
  const toggled = createMemo(() => keep<boolean | null>(`open:${p.item.id}`, null));
  const open = () => toggled()[0]() ?? (isEdit(p.item) || p.plan || !!p.item.result?.error);
  const line = () => (p.item.name === "TodoWrite" ? todoLine(p.item.input) : tilde(toolLine(p.item.input) ?? ""));
  const state = () => (p.item.result ? (p.item.result.error ? "error" : "ok") : "running");
  const edit = createMemo(() => change(p.item));
  return (
    <div class="group">
      <button
        class="flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1 text-left text-sm transition-colors hover:bg-hover"
        onClick={() => toggled()[1](!open())}
      >
        <span class={cls("grid size-5 shrink-0 place-items-center rounded-md", state() === "error" ? "bg-danger-soft text-danger" : "bg-hover text-fg-3")}>
          <Switch fallback={<Wrench size={11} />}>
            <Match when={state() === "running"}>
              <Spinner size={10} />
            </Match>
            <Match when={state() === "error"}>
              <X size={11} />
            </Match>
          </Switch>
        </span>
        <span class="shrink-0 font-medium text-fg-2">{p.item.name}</span>
        <span class="min-w-0 truncate font-mono text-xs text-fg-3">{line().split("\n")[0]}</span>
        <Show when={edit()}>
          {(c) => (
            <span class="shrink-0 font-mono text-xs">
              <span class="text-add">+{c().added}</span> <span class="text-del">−{c().removed}</span>
            </span>
          )}
        </Show>
        <ChevronDown size={13} class={cls("ml-auto shrink-0 text-fg-3 opacity-0 transition-[opacity,transform] group-hover:opacity-100", open() && "rotate-180 opacity-100")} />
      </button>
      <Show when={open()}>
        <div class="mb-2 ml-9 mt-1 flex flex-col gap-2 animate-fade-in">
          <Show
            when={edit()}
            fallback={
              <>
                <ToolDetail name={p.item.name} input={p.item.input} compact />
                <Show when={p.item.result?.text}>
                  <pre class={cls("max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg border px-3 py-2 font-mono text-xs leading-relaxed", p.item.result!.error ? "border-danger/30 bg-danger-soft text-danger" : "border-line bg-bg text-fg-2")}>
                    {p.item.result!.text}
                  </pre>
                </Show>
              </>
            }
          >
            {(c) => <EditView id={p.item.id} agent={p.agent} change={c()} />}
          </Show>
        </div>
      </Show>
    </div>
  );
}

const FOLD = 3;

/** A long run of tool calls folds to its last few, so the messages around it stay readable. Edits never fold. */
function ToolGroup(p: { items: Tool[]; agent: Owner; plan: string | null }) {
  const [open, setOpen] = createSignal(false);
  const keepShown = (it: Tool, i: number) => isEdit(it) || it.id === p.plan || !!it.result?.error || i >= p.items.length - FOLD;
  const shown = createMemo(() => (open() ? p.items : p.items.filter(keepShown)));
  const hidden = () => p.items.length - shown().length;
  const counts = () => {
    const m = new Map<string, number>();
    p.items.forEach((it, i) => keepShown(it, i) || m.set(it.name, (m.get(it.name) ?? 0) + 1));
    return [...m].map(([n, c]) => (c > 1 ? `${n} ×${c}` : n)).join(", ");
  };
  return (
    <div class="-my-1 flex flex-col">
      <Show when={hidden() > 0}>
        <button class="flex items-center gap-2 rounded-lg px-2 py-1 text-left text-sm text-fg-3 hover:bg-hover hover:text-fg-2" onClick={() => setOpen(true)}>
          <span class="grid size-5 place-items-center rounded-md bg-hover">
            <Wrench size={11} />
          </span>
          {hidden()} more tool calls
          <span class="truncate text-fg-3/80">· {counts()}</span>
        </button>
      </Show>
      <Index each={shown()}>{(it) => <ToolRow item={it()} agent={p.agent} plan={it().id === p.plan} />}</Index>
    </div>
  );
}

const message = (e: Entry, kind: "user" | "assistant") => (e.kind === "msg" && e.item.kind === kind ? e.item : null);
const answer = (e: Entry) => e.kind === "msg" && !!e.answer;

/** Tool calls between two messages fold into one group, and a turn that edited files ends with a list of them. */
function group(items: ConversationItem[], done: boolean) {
  const out: Entry[] = [];
  let turn: Change[] = [];
  const flush = () => {
    if (turn.length) out.push({ kind: "changes", changes: turn });
    turn = [];
  };
  // Claude's last text in a finished turn is the answer; text between tool calls is narration.
  const answers = new Set<number>();
  let last = -1;
  items.forEach((it, i) => {
    if (it.kind === "user") {
      if (last >= 0) answers.add(last);
      last = -1;
    } else last = it.kind === "assistant" ? i : -1;
  });
  if (done && last >= 0) answers.add(last);
  for (const [i, it] of items.entries()) {
    if (it.kind === "user") flush();
    if (it.kind === "tool" && it.name === "AskUserQuestion") out.push({ kind: "asked", tool: it });
    else if (it.kind === "tool") {
      const c = change(it);
      if (c) turn.push(c);
      const last = out[out.length - 1];
      if (last?.kind === "tools") last.items.push(it);
      else out.push({ kind: "tools", items: [it] });
    } else out.push({ kind: "msg", item: it, answer: answers.has(i) });
  }
  if (done) flush();
  return out;
}

/** action adds a control under each answer from Claude. */
export function Conversation(p: { agent: Agent; action?: (text: string) => JSX.Element }) {
  const a = () => p.agent;
  // Reload when the transcript changes; a working agent writes many times a second, so at most twice a second.
  // Not a debounce: while the agent works the changes never pause, and a debounce would wait for a pause.
  const [tick, setTick] = createSignal(a().activity);
  let timer: number | undefined;
  let loadedAt = 0;
  createEffect(
    on(
      () => a().activity,
      () => {
        if (timer !== undefined) return;
        timer = window.setTimeout(() => {
          timer = undefined;
          loadedAt = Date.now();
          setTick(a().activity);
        }, Math.max(0, loadedAt + 500 - Date.now()));
      },
    ),
  );
  onCleanup(() => clearTimeout(timer));
  let last: (Conv & { key: string }) | undefined;
  const [conv] = safeResource(
    () => [a().key, tick()] as const,
    async ([key]) => {
      const prev = last?.key === key ? last : undefined;
      const c = await getJSON<Conv>(`/api/conversation?agent=${encodeURIComponent(key)}${prev?.gen !== undefined ? `&after=${prev.gen}` : ""}`);
      const next = { ...c, key, items: c.full === false && prev ? merge(prev.items, c.items, c.start ?? 0) : c.items };
      // A slow answer must not replace a newer one as the base for the next request.
      if (last?.key !== key || (next.gen ?? 0) >= (last.gen ?? 0)) last = next;
      return next;
    },
  );
  // After a switch to another agent the last one's transcript stays in conv.latest until the new one loads.
  const current = () => {
    const c = conv.latest;
    if (c?.key === a().key) return c;
    // A new Claude writes no transcript before its first prompt: show its greeting at once, not a skeleton that the greeting then replaces.
    return a().activity ? undefined : { key: a().key, items: [] };
  };

  const plan = createMemo(() => planOf(current()?.items ?? []));

  // A prompt you sent shows at once; it goes when the transcript shows it, queued or read.
  const unseen = createMemo(() => {
    const c = current();
    const mine = sent()[a().key] ?? [];
    if (!c || !mine.length) return mine;
    const seen = (s: { text: string; at: number }) =>
      (c.queued ?? []).some((q) => same(q, s.text)) || c.items.some((it) => it.kind === "user" && Date.parse(it.ts) >= s.at - 10_000 && same(it.text, s.text));
    return mine.filter((s) => !seen(s));
  });
  createEffect(() => {
    const mine = sent()[a().key] ?? [];
    const left = new Set(unseen().map((s) => s.id));
    const gone = mine.filter((s) => !left.has(s.id)).map((s) => s.id);
    if (gone.length) forgetSent(a().key, gone);
  });
  const queuedCount = () => (current()?.queued?.length ?? 0) + unseen().length;

  // A sent prompt makes the agent work a moment before the transcript shows the prompt.
  // Until then the last turn stays finished, so its answer keeps its card.
  let restedAt = -1;
  createEffect(on(() => a().key, () => (restedAt = -1)));
  const finished = createMemo(() => {
    const n = current()?.items.length ?? 0;
    if (a().status !== "working") restedAt = n;
    return a().status !== "working" || n === restedAt;
  });

  // The turn is over when Claude rests and spoke last.
  const done = createMemo(() => {
    const items = current()?.items ?? [];
    const last = items[items.length - 1];
    if (a().status !== "idle" || last?.kind !== "assistant" || unseen().length) return null;
    const asked = [...items].reverse().find((it) => it.kind === "user");
    return { took: asked ? took(asked.ts, last.ts) : null, at: last.ts };
  });

  // The turn started with the last prompt Claude read.
  const since = createMemo(() => {
    if (a().status !== "working") return null;
    const items = current()?.items ?? [];
    for (let i = items.length - 1; i >= 0; i--) if (items[i].kind === "user") return items[i].ts;
    return null;
  });

  let scroller!: HTMLDivElement;
  const [stuck, setStuck] = createSignal(true);
  const onScroll = () => setStuck(scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80);
  const toBottom = (smooth = false) => scroller?.scrollTo({ top: scroller.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  createEffect(
    on(
      () => [current()?.items.length, queuedCount(), !!done(), a().status === "working"],
      () => {
        if (stuck()) requestAnimationFrame(() => toBottom());
      },
    ),
  );
  createEffect(on(() => a().key, () => setStuck(true)));
  // The reply box grows with the text and shrinks the chat; keep the latest message in view.
  createEffect(() => {
    const ro = new ResizeObserver(() => stuck() && toBottom());
    ro.observe(scroller);
    onCleanup(() => ro.disconnect());
  });

  let replyEl: HTMLTextAreaElement | undefined;
  let focusedFor: string | null = null;
  // Focus the reply box once per agent, when it shows. Not on phones: the keyboard would cover the page.
  createEffect(() => {
    if (!current() || focusedFor === a().key) return;
    focusedFor = a().key;
    if (typing(document.activeElement) || !matchMedia("(min-width: 640px)").matches) return;
    requestAnimationFrame(() => replyEl?.focus());
  });

  return (
    <div class="relative flex h-full min-h-0 flex-col">
      <div ref={scroller} onScroll={onScroll} class="relative min-h-0 flex-1 overflow-y-auto">
        <div class="mx-auto flex w-full max-w-5xl flex-col gap-4 px-4 py-6 sm:px-8">
          <Show when={current()} fallback={<div class="flex flex-col gap-3">{[0, 1, 2].map(() => <div class="skeleton h-16" />)}</div>}>
            <Show when={current()!.truncated}>
              <div class="text-center text-sm text-fg-3">Earlier messages are in the full transcript</div>
            </Show>
            <Show when={!current()!.items.length}>
              <div class="flex flex-col items-center gap-2 py-16 text-center animate-fade-in">
                <img src="/logo-juggling.webp" alt="" class="mb-2 size-24" />
                <div class="text-xl font-semibold text-fg">{greeting(a().key)}</div>
                <div class="font-mono text-sm text-fg-3">
                  {basename(a().path)}
                  <Show when={a().branch}> · {a().branch}</Show>
                </div>
                <div class="text-sm text-fg-3">Write the first prompt below.</div>
              </div>
            </Show>
            <Messages items={current()!.items} agent={a()} finished={finished()} plan={plan()} action={p.action} />
            <Index each={current()!.queued ?? []}>
              {(t) => (
                <div class="ml-auto flex max-w-[min(85%,65ch)] flex-col items-end gap-1 animate-fade-in" title="Claude reads it when it gets to a pause">
                  <div class="whitespace-pre-wrap break-words rounded-2xl rounded-br-md border border-dashed border-accent/50 px-4 py-2.5 text-md text-fg-2">{t()}</div>
                  <span class="text-xs text-fg-3">Queued</span>
                </div>
              )}
            </Index>
            <Index each={unseen()}>
              {(s) => (
                <div class="ml-auto flex max-w-[min(85%,65ch)] flex-col items-end gap-1 animate-fade-in">
                  <div class="whitespace-pre-wrap break-words rounded-2xl rounded-br-md border border-dashed border-accent/50 px-4 py-2.5 text-md text-fg-2">{s().text}</div>
                  <span class="flex items-center gap-1.5 text-xs text-fg-3">
                    <Spinner size={9} /> {a().status === "working" ? "Queuing…" : "Sending…"}
                  </span>
                </div>
              )}
            </Index>
            <Show when={done()}>
              {(d) => (
                <div class="flex items-center gap-2 text-sm text-idle animate-fade-in" title={new Date(d().at).toLocaleString()}>
                  <span class="grid size-5 place-items-center rounded-full bg-idle-soft">
                    <Check size={12} stroke-width={2.5} />
                  </span>
                  <span class="font-medium">Done</span>
                  <Show when={d().took}>
                    <span class="text-fg-3">· took {d().took}</span>
                  </Show>
                </div>
              )}
            </Show>
          </Show>
        </div>
      </div>
      <Show when={!stuck()}>
        <button
          class="absolute bottom-28 left-1/2 z-10 -translate-x-1/2 rounded-full border border-line-strong bg-raised px-3 py-1 text-sm text-fg-2 shadow-float hover:text-fg animate-pop-in"
          onClick={() => toBottom(true)}
        >
          ↓ Latest
        </button>
      </Show>
      <Composer agent={a()} ref={(el) => (replyEl = el)} since={since()} queued={queuedCount()} />
    </div>
  );
}

/** Questions Claude asked, each with the answer it got, so they stay in the chat once answered. */
function Asked(p: { tool: Tool }) {
  const qs = () => questionsOf(p.tool) ?? [];
  const answers = () => answersOf(p.tool.result?.text ?? "");
  return (
    <div class="flex flex-col gap-2 rounded-xl border border-line px-4 py-3 text-sm animate-fade-in">
      <Index each={qs()}>
        {(q) => (
          <div>
            <div class="text-fg-3">{q().question}</div>
            <div class="font-medium text-fg">{answers().get(q().question) ?? "—"}</div>
          </div>
        )}
      </Index>
      <Show when={p.tool.result && !answers().size}>
        <div class="text-fg-3">{p.tool.result!.text}</div>
      </Show>
    </div>
  );
}

/** The messages and tool calls of a conversation, without the parts that need a live agent. */
function Messages(p: { items: ConversationItem[]; agent: Owner; finished: boolean; plan: string | null; action?: (text: string) => JSX.Element }) {
  return (
    <Index each={group(p.items, p.finished)}>
      {(g) => (
        <Switch>
          <Match when={g().kind === "tools" && (g() as Extract<Entry, { kind: "tools" }>)}>
            {(t) => <ToolGroup items={t().items} agent={p.agent} plan={p.plan} />}
          </Match>
          <Match when={g().kind === "asked" && (g() as Extract<Entry, { kind: "asked" }>)}>
            {(e) => <Asked tool={e().tool} />}
          </Match>
          <Match when={g().kind === "changes" && (g() as Extract<Entry, { kind: "changes" }>)}>
            {(c) => <TurnChanges agent={p.agent} changes={c().changes} />}
          </Match>
          <Match when={message(g(), "user")}>
            {(m) => (
              <div class="ml-auto max-w-[min(85%,65ch)] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-accent-soft px-4 py-2.5 text-md text-fg animate-fade-in">
                {m().text}
              </div>
            )}
          </Match>
          <Match when={message(g(), "assistant")}>
            {(m) => (
              <Show
                when={answer(g())}
                fallback={<Markdown text={m().text} class="text-base text-fg-2 animate-fade-in" />}
              >
                <div class="rounded-xl border border-line bg-raised px-5 py-4 animate-fade-in">
                  <Markdown text={m().text} class="text-md text-fg" />
                  {p.action?.(m().text)}
                </div>
              </Show>
            )}
          </Match>
        </Switch>
      )}
    </Index>
  );
}

function planOf(items: ConversationItem[]) {
  let id: string | null = null;
  for (const it of items) if (it.kind === "tool" && it.name === "TodoWrite") id = it.id;
  return id;
}

/** An earlier session, read only. */
export function PastConversation(p: { owner: Owner; path: string; session: string }) {
  const [conv] = safeResource(
    () => [p.path, p.session] as const,
    ([path, session]) => getJSON<Conv>(`/api/conversation?path=${encodeURIComponent(path)}&session=${encodeURIComponent(session)}`),
  );
  let scroller!: HTMLDivElement;
  createEffect(on(() => conv.latest, () => requestAnimationFrame(() => scroller?.scrollTo({ top: scroller.scrollHeight }))));
  return (
    <div ref={scroller} class="h-full min-h-0 overflow-y-auto">
      <div class="mx-auto flex w-full max-w-5xl flex-col gap-4 px-4 py-6 sm:px-8">
        <Show when={conv.latest} fallback={<div class="flex flex-col gap-3">{[0, 1, 2].map(() => <div class="skeleton h-16" />)}</div>}>
          {(c) => (
            <>
              <Show when={c().truncated}>
                <div class="text-center text-sm text-fg-3">Earlier messages are in the full transcript</div>
              </Show>
              <Show when={c().missing || !c().items.length}>
                <div class="py-16 text-center text-sm text-fg-3">This session has no messages to show.</div>
              </Show>
              <Messages items={c().items} agent={p.owner} finished plan={planOf(c().items)} />
            </>
          )}
        </Show>
      </div>
    </div>
  );
}

/** Docked above the reply box, so it shows wherever the chat is scrolled. */
function WorkingBar(p: { agent: Agent; since: string | null; queued: number }) {
  const [now, setNow] = createSignal(Date.now());
  const t = window.setInterval(() => setNow(Date.now()), 1000);
  onCleanup(() => clearInterval(t));
  const elapsed = () => (p.since ? took(p.since, new Date(now()).toISOString()) : null);
  return (
    <div class="mb-2.5 flex min-w-0 items-center gap-2.5 text-sm animate-fade-in" role="status">
      <span class="grid size-6 shrink-0 place-items-center rounded-full bg-working-soft text-working">
        <Spinner size={13} />
      </span>
      <span class="shrink-0 font-medium text-working">Working</span>
      <span class="min-w-0 truncate text-fg-2">{p.agent.tool ?? "Thinking…"}</span>
      <Show when={p.queued}>
        <span class="shrink-0 text-fg-3">· {p.queued} queued</span>
      </Show>
      <Show when={elapsed()}>
        <span class="ml-auto shrink-0 font-mono text-xs tabular-nums text-fg-3">{elapsed()}</span>
      </Show>
      <Show when={p.agent.reachable}>
        <Button variant="ghost" size="sm" class={cls("shrink-0", !elapsed() && "ml-auto")} title="Interrupt (Escape in Claude)" onClick={() => act({ type: "interrupt", agent: p.agent.key })}>
          <Stop size={12} /> Stop
        </Button>
      </Show>
    </div>
  );
}

/** Claude's AskUserQuestion dialog as choices, one question at a time like Claude Code: an option or your own text each. */
export function Questions(p: { agent: Agent; questions: Question[] }) {
  const [chosen, setChosen] = createSignal<string[][]>(p.questions.map(() => []));
  const [other, setOther] = createSignal<string[]>(p.questions.map(() => ""));
  const [step, setStep] = createSignal(0);
  const last = () => step() === p.questions.length - 1;
  const answers = () => chosen().map((c, i) => (other()[i].trim() ? [...c, other()[i].trim()] : c));
  const answered = (i: number) => answers()[i].length > 0;
  const pick = (i: number, label: string) => {
    const multi = p.questions[i].multiSelect;
    setChosen((all) => all.map((c, j) => (j !== i ? c : multi ? (c.includes(label) ? c.filter((l) => l !== label) : [...c, label]) : [label])));
    if (!multi && !last()) setStep(i + 1);
  };
  const typeOther = (i: number, text: string) => {
    setOther((all) => all.map((t, j) => (j === i ? text : t)));
    if (!p.questions[i].multiSelect) setChosen((all) => all.map((c, j) => (j === i ? [] : c)));
  };
  const key = () => `answer:${p.agent.key}`;
  const [sending, setSending] = createSignal(false);
  const send = async () => {
    setSending(true);
    if (!(await act(answerAction(p.agent.key, p.agent.pending_tool!, p.questions, answers()), { key: key() })).ok) setSending(false);
  };
  return (
    <Show
      when={!sending()}
      fallback={
        <div class="flex flex-col gap-2 text-sm">
          <div class="flex items-center gap-2 text-fg-3">
            <Spinner size={13} /> Sending your answers to Claude…
          </div>
          <Index each={p.questions}>
            {(q, i) => (
              <div>
                <div class="text-fg-3">{q().question}</div>
                <div class="font-medium text-fg">{answers()[i].join(", ")}</div>
              </div>
            )}
          </Index>
        </div>
      }
    >
      <div class="flex flex-col gap-3">
        <Show when={p.questions.length > 1}>
          <div class="flex flex-wrap gap-1" role="tablist">
            <Index each={p.questions}>
              {(q, i) => (
                <button
                  role="tab"
                  aria-selected={step() === i}
                  class={cls("flex items-center gap-1 rounded-md px-2 py-0.5 text-xs", step() === i ? "bg-hover text-fg" : "text-fg-3 hover:text-fg")}
                  onClick={() => setStep(i)}
                >
                  <Show when={answered(i)}>
                    <Check size={12} stroke-width={2.25} />
                  </Show>
                  {q().header || `${i + 1}`}
                </button>
              )}
            </Index>
          </div>
        </Show>
        <Index each={p.questions}>
          {(q, i) => (
            <Show when={step() === i}>
              <fieldset class="flex flex-col gap-1">
                <legend class="mb-1 text-sm text-fg">
                  <Show when={p.questions.length > 1}>
                    <span class="mr-2 text-xs text-fg-3">
                      {i + 1}/{p.questions.length}
                    </span>
                  </Show>
                  {q().question}
                </legend>
                <div class="max-h-[40vh] overflow-y-auto">
                  <Index each={q().options}>
                    {(o) => (
                      <label class="flex cursor-pointer items-start gap-2 rounded-lg px-2 py-1 text-sm hover:bg-hover">
                        <input
                          type={q().multiSelect ? "checkbox" : "radio"}
                          name={`q${i}`}
                          class="mt-1"
                          checked={chosen()[i].includes(o().label)}
                          onChange={() => pick(i, o().label)}
                        />
                        <span>
                          <span class="text-fg">{o().label}</span>
                          <Show when={o().description}>
                            <span class="block text-fg-3">{o().description}</span>
                          </Show>
                        </span>
                      </label>
                    )}
                  </Index>
                </div>
                <input
                  class="ml-2 rounded-lg border border-line bg-panel px-2 py-1 text-sm"
                  placeholder="Other…"
                  aria-label={`Other answer to ${q().question}`}
                  value={other()[i]}
                  onInput={(e) => typeOther(i, e.currentTarget.value)}
                />
              </fieldset>
            </Show>
          )}
        </Index>
        <div class="flex flex-wrap gap-2">
          <Show when={step() > 0}>
            <Button size="sm" onClick={() => setStep(step() - 1)}>
              Back
            </Button>
          </Show>
          <Show
            when={last()}
            fallback={
              <Button variant="primary" size="sm" disabled={!answered(step())} onClick={() => setStep(step() + 1)}>
                Next
              </Button>
            }
          >
            <Button variant="approve" size="sm" disabled={!p.agent.reachable || answers().some((a) => !a.length)} loading={isBusy(key())} onClick={send}>
              <Check size={14} stroke-width={2.25} /> Answer
            </Button>
          </Show>
          <Button size="sm" variant="ghost" class="ml-auto" disabled={!p.agent.reachable} loading={isBusy(`deny:${p.agent.key}`)} onClick={() => act({ type: "deny", agent: p.agent.key, pending_tool: p.agent.pending_tool }, { key: `deny:${p.agent.key}` })}>
            <X size={14} /> Skip
          </Button>
        </div>
      </div>
    </Show>
  );
}

/** Claude Code's first-run question: trust the folder, or exit. */
export function TrustButtons(p: { agent: Agent }) {
  const trust = (yes: boolean) => act({ type: "trust", agent: p.agent.key, trust: yes }, { key: `trust:${p.agent.key}` });
  return (
    <div class="flex gap-2">
      <Button variant="approve" size="sm" disabled={!p.agent.reachable} loading={isBusy(`trust:${p.agent.key}`)} onClick={() => trust(true)}>
        <Check size={14} stroke-width={2.25} /> Trust
      </Button>
      <Button size="sm" disabled={!p.agent.reachable} onClick={() => trust(false)} title="Exit Claude">
        <X size={14} /> Exit
      </Button>
    </div>
  );
}

export function Composer(p: { agent: Agent; ref?: (el: HTMLTextAreaElement) => void; since?: string | null; queued?: number }) {
  const a = () => p.agent;
  return (
    <div class="relative border-t border-line bg-panel/80 backdrop-blur">
      <Show when={a().status === "working"}>
        <div class="working-line absolute inset-x-0 -top-px h-0.5" aria-hidden="true" />
      </Show>
      <div class="mx-auto w-full max-w-5xl px-4 pb-4 pt-3 sm:px-8">
        <Show when={a().status === "working" && !a().needs_permission}>
          <WorkingBar agent={a()} since={p.since ?? null} queued={p.queued ?? 0} />
        </Show>
        <Show when={a().needs_trust}>
          <div class="mb-3 rounded-xl border border-waiting/40 bg-waiting-soft/50 p-3 animate-pop-in">
            <div class="mb-1 text-sm font-medium text-waiting">Do you trust the files in this folder?</div>
            <div class="mb-3 text-sm text-fg-2">
              Claude can read, change and run files in <span class="font-mono">{tilde(a().path)}</span>.
            </div>
            <TrustButtons agent={a()} />
          </div>
        </Show>
        <Show when={a().needs_permission}>
          <div class="mb-3 rounded-xl border border-waiting/40 bg-waiting-soft/50 p-3 animate-pop-in">
            <div class="mb-2 text-sm font-medium text-waiting">{a().message ?? "Claude asks for permission"}</div>
            <Show
              when={questionsOf(a().pending_tool)}
              fallback={
                <>
                  <Show when={a().pending_tool}>
                    {(t) => (
                      <div class="mb-3">
                        <Show when={change({ kind: "tool", id: "pending", ts: "", summary: null, ...t() }, false)} fallback={<ToolDetail name={t().name} input={t().input} compact />}>
                          {(c) => <EditView id={`pending:${a().key}`} agent={a()} change={c()} class="max-h-[40vh]" />}
                        </Show>
                      </div>
                    )}
                  </Show>
                  <div class="flex gap-2">
                    <Button variant="approve" size="sm" disabled={!a().reachable} loading={isBusy(`approve:${a().key}`)} onClick={() => act({ type: "approve", agent: a().key, pending_tool: a().pending_tool }, { key: `approve:${a().key}` })}>
                      <Check size={14} stroke-width={2.25} /> Approve
                    </Button>
                    <Button size="sm" disabled={!a().reachable} loading={isBusy(`deny:${a().key}`)} onClick={() => act({ type: "deny", agent: a().key, pending_tool: a().pending_tool }, { key: `deny:${a().key}` })}>
                      <X size={14} /> Deny
                    </Button>
                  </div>
                </>
              }
            >
              {(qs) => <Questions agent={a()} questions={qs()} />}
            </Show>
          </div>
        </Show>
        <div class="flex items-end gap-2">
          <Reply agent={a()} ref={p.ref} class="flex-1" placeholder={a().status === "working" ? "Queue a message for Claude…" : undefined} />
        </div>
        <SessionBar agent={a()} />
      </div>
    </div>
  );
}

/** The context window, the model, and the commands that change them, typed into the agent as slash commands. */
function SessionBar(p: { agent: Agent }) {
  const a = () => p.agent;
  // A command typed while Claude works waits in its queue; a permission dialog would eat it.
  const ready = () => a().reachable && a().status !== "working" && !a().needs_permission;
  const why = () => (!a().reachable ? "This agent cannot get input from here" : ready() ? undefined : "Wait until Claude is done");
  const run = (text: string) => act({ type: "reply", agent: a().key, text }, { key: `cmd:${a().key}:${text}` });
  return (
    <div class="mt-2 flex flex-wrap items-center gap-1 text-sm text-fg-3">
      <Show when={a().context && a().context_limit}>
        <ContextMeter used={a().context!} limit={a().context_limit!} class="px-1" />
      </Show>
      <div class="ml-auto flex items-center gap-0.5">
        <MenuButton
          size="sm"
          label={why() ?? "Change the model"}
          icon={<Juggle size={13} />}
          text={modelName(a().model) ?? "Model"}
          align="right"
          disabled={!ready()}
          items={MODELS.map((m) => ({ label: m.label, hint: modelName(a().model) === m.label ? "current" : undefined, run: () => void run(`/model ${m.arg}`) }))}
        />
        <Button size="sm" variant="ghost" disabled={!ready()} loading={isBusy(`cmd:${a().key}:/compact`)} onClick={() => run("/compact")} title={why() ?? "Summarize the conversation to free context (/compact)"}>
          <Layers size={13} /> Compact
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={!ready()}
          title={why() ?? "Start over with an empty context (/clear)"}
          onClick={() => ask({ title: "Clear the conversation?", body: "Claude forgets everything in this session and starts over. Changed files stay as they are.", confirm: "Clear", danger: true, run: () => run("/clear") })}
        >
          <Trash size={13} /> Clear
        </Button>
      </div>
    </div>
  );
}
