export interface NeedsJob {
  name: string;
  needs?: string[] | null;
}

/** [needed, needing] pairs, for needs on jobs that are in the pipeline. */
export function needEdges(jobs: NeedsJob[]): [string, string][] {
  const names = new Set(jobs.map((j) => j.name));
  return jobs.flatMap((j) => (j.needs ?? []).filter((n) => n !== j.name && names.has(n)).map((n): [string, string] => [n, j.name]));
}

/** The job with all jobs it needs and all jobs that need it, through any number of steps. */
export function needChain(edges: [string, string][], name: string): Set<string> {
  const out = new Set([name]);
  for (const [match, add] of [
    [1, 0],
    [0, 1],
  ] as const) {
    const seen = new Set([name]);
    const todo = [name];
    while (todo.length) {
      const n = todo.pop()!;
      for (const e of edges) {
        if (e[match] !== n || seen.has(e[add])) continue;
        seen.add(e[add]);
        out.add(e[add]);
        todo.push(e[add]);
      }
    }
  }
  return out;
}
