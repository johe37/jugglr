import { Index, Show } from "solid-js";
import { cls } from "../util";
import { Plus, X } from "./icons";
import { IconButton } from "./ui";

/** A CI/CD variable as GitLab has them: a value, or a file whose path the variable holds. */
export type VarRow = { key: string; value: string; file: boolean; path?: string };

const input = "h-8 min-w-0 rounded-lg border border-line-strong bg-raised px-2 text-sm outline-none focus:border-accent/60";

/** Rows of variables to edit. With paths, a file can name where the jobs see it. */
export function VariableRows(p: { rows: VarRow[]; set: (rows: VarRow[]) => void; paths?: boolean }) {
  let list!: HTMLDivElement;
  const edit = (i: number, change: Partial<VarRow>) => p.set(p.rows.map((r, j) => (j === i ? { ...r, ...change } : r)));
  const add = () => {
    p.set([...p.rows, { key: "", value: "", file: false }]);
    [...list.querySelectorAll<HTMLInputElement>("input[data-key]")].at(-1)?.focus();
  };
  const load = (i: number, files: FileList | null) => {
    const f = files?.[0];
    if (f) void f.text().then((text) => edit(i, { value: text }));
  };
  return (
    <div ref={list} class="flex flex-col gap-1.5">
      {/* Index, not For: For would remake an edited row's inputs on each key and lose the focus. */}
      <Index each={p.rows}>
        {(row, i) => (
          <div class="flex flex-col gap-1.5">
            <div class="flex items-start gap-1.5">
              <select class={cls(input, "w-24 shrink-0")} aria-label="Type" value={row().file ? "file" : "var"} onChange={(e) => edit(i, { file: e.currentTarget.value === "file" })}>
                <option value="var">Variable</option>
                <option value="file">File</option>
              </select>
              <input data-key class={cls(input, "w-1/3 font-mono")} placeholder="KEY" value={row().key} onInput={(e) => edit(i, { key: e.currentTarget.value })} />
              <Show when={row().file} fallback={<input class={cls(input, "flex-1 font-mono")} placeholder="Value" value={row().value} onInput={(e) => edit(i, { value: e.currentTarget.value })} />}>
                <textarea
                  rows={3}
                  spellcheck={false}
                  class="min-w-0 flex-1 resize-y rounded-lg border border-line-strong bg-raised px-2 py-1 font-mono text-xs outline-none focus:border-accent/60"
                  placeholder="File content"
                  value={row().value}
                  onInput={(e) => edit(i, { value: e.currentTarget.value })}
                />
              </Show>
              <IconButton label="Remove" class="mt-0.5 size-7 shrink-0" onClick={() => p.set(p.rows.filter((_, j) => j !== i))}>
                <X size={12} />
              </IconButton>
            </div>
            <Show when={row().file}>
              <div class="flex items-center gap-1.5 pl-[6.375rem] pr-[2.125rem]">
                <Show when={p.paths}>
                  <input
                    class={cls(input, "flex-1 font-mono")}
                    placeholder={`Path in the job (default /jugglr-files/profile/${row().key || "KEY"})`}
                    value={row().path ?? ""}
                    onInput={(e) => edit(i, { path: e.currentTarget.value })}
                  />
                </Show>
                <label class="cursor-pointer text-sm text-accent hover:underline">
                  Load file…
                  <input type="file" class="hidden" onChange={(e) => (load(i, e.currentTarget.files), (e.currentTarget.value = ""))} />
                </label>
              </div>
            </Show>
          </div>
        )}
      </Index>
      <button class="inline-flex w-max items-center gap-1 text-sm text-accent hover:underline" onClick={add}>
        <Plus size={12} /> Add
      </button>
    </div>
  );
}
