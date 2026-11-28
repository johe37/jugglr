/** A line in one half of a row: from a column at its top to a column at its bottom. */
export interface Line {
  from: number;
  to: number;
  color: number;
  dim: boolean;
}

export interface GraphRow {
  col: number;
  color: number;
  dim: boolean;
  /** The lanes that cross the row's top edge, and its bottom edge. */
  lanesIn: number;
  lanesOut: number;
  /** Top half, from the top edge to the node: the lanes that end at the node. */
  into: Line[];
  /** Bottom half, from the node to the lanes of its parents. */
  out: Line[];
  /** Lanes that pass the node by, top to bottom. */
  through: Line[];
}

interface Lane {
  /** The commit the lane goes down to. */
  sha: string;
  color: number;
  dim: boolean;
}

/** The open lanes after the last row: give it back with the next page, so its lanes go on. */
export interface GraphState {
  lanes: (Lane | null)[];
  colors: number;
}

export const MAX_LANES = 6;
/** Color 0 is the first lane's: the branch's own first-parent line. */
export const COLORS = 5;

export function emptyGraph(): GraphState {
  return { lanes: [], colors: 0 };
}

/** The graph rows for commits in topological order, newest first. Lanes past max share the last column. */
export function graph(
  commits: readonly { sha: string; parents?: readonly string[] }[],
  start: GraphState = emptyGraph(),
  dim: (i: number) => boolean = () => false,
  max = MAX_LANES,
): { rows: GraphRow[]; state: GraphState } {
  const lanes = [...start.lanes];
  let colors = start.colors;
  const at = (i: number) => Math.min(i, max - 1);
  const free = () => {
    const i = lanes.indexOf(null);
    return i < 0 ? lanes.length : i;
  };
  const newColor = () => (colors++ === 0 ? 0 : 1 + ((colors - 2) % (COLORS - 1)));
  const count = () => {
    let n = lanes.length;
    while (n && !lanes[n - 1]) n--;
    return Math.min(n, max);
  };

  const rows = commits.map((c, i): GraphRow => {
    const lanesIn = count();
    const into: Line[] = [];
    const through: Line[] = [];
    let col = -1;
    lanes.forEach((l, j) => {
      if (l?.sha !== c.sha) return;
      if (col < 0) col = j;
      into.push({ from: at(j), to: at(col), color: l.color, dim: l.dim });
      if (j !== col) lanes[j] = null;
    });
    const d = dim(i);
    let color: number;
    if (col < 0) {
      col = free();
      color = newColor();
    } else color = lanes[col]!.color;
    lanes.forEach((l, j) => l && j !== col && through.push({ from: at(j), to: at(j), color: l.color, dim: l.dim }));

    const out: Line[] = [];
    const [first, ...rest] = c.parents ?? [];
    lanes[col] = first ? { sha: first, color, dim: d } : null;
    if (first) out.push({ from: at(col), to: at(col), color, dim: d });
    for (const p of rest) {
      let j = lanes.findIndex((l) => l?.sha === p);
      if (j < 0) {
        j = free();
        lanes[j] = { sha: p, color: newColor(), dim: d };
      }
      out.push({ from: at(col), to: at(j), color: lanes[j]!.color, dim: d });
    }
    while (lanes.length && !lanes[lanes.length - 1]) lanes.pop();
    return { col: at(col), color, dim: d, lanesIn, lanesOut: count(), into, out, through };
  });
  return { rows, state: { lanes, colors } };
}
