// A split tab's layout: tmux windows side by side, as a tree of rows and columns.
// Sizes are fractions of the parent group and add up to 1.

export type Dir = "row" | "col";
export type Node = { leaf: string } | { dir: Dir; sizes: number[]; children: Node[] };
export type Edge = "left" | "right" | "top" | "bottom";
export type Rect = { x: number; y: number; w: number; h: number };

export const MAX_PANES = 4;

const isLeaf = (n: Node): n is { leaf: string } => "leaf" in n;

export function leaves(n: Node): string[] {
  return isLeaf(n) ? [n.leaf] : n.children.flatMap(leaves);
}

const fractions = (sizes: number[]) => {
  const sum = sizes.reduce((a, b) => a + b, 0);
  return sum > 0 ? sizes.map((s) => s / sum) : sizes.map(() => 1 / sizes.length);
};

/** Drop the leaves that keep rejects, lift groups of one child and merge a group into a parent of the same direction. */
export function normalize(n: Node, keep: (id: string) => boolean = () => true): Node | null {
  if (isLeaf(n)) return keep(n.leaf) ? n : null;
  const children: Node[] = [];
  const sizes: number[] = [];
  n.children.forEach((c, i) => {
    const m = normalize(c, keep);
    if (!m) return;
    const size = n.sizes[i] ?? 1 / n.children.length;
    if (!isLeaf(m) && m.dir === n.dir) {
      m.children.forEach((cc, j) => (children.push(cc), sizes.push(size * m.sizes[j])));
    } else {
      children.push(m);
      sizes.push(size);
    }
  });
  if (!children.length) return null;
  if (children.length === 1) return children[0];
  return { dir: n.dir, sizes: fractions(sizes), children };
}

const dirOf = (e: Edge): Dir => (e === "left" || e === "right" ? "row" : "col");
const before = (e: Edge) => e === "left" || e === "top";

/** Put leaf next to target, on the given edge of it. A full tree, or a target that is not in it, stays as it is. */
export function insert(tree: Node, target: string, leaf: string, edge: Edge): Node {
  const ids = leaves(tree);
  if (!ids.includes(target) || ids.includes(leaf) || ids.length >= MAX_PANES) return tree;
  const dir = dirOf(edge);
  const walk = (n: Node): Node => {
    if (isLeaf(n)) {
      if (n.leaf !== target) return n;
      return { dir, sizes: [0.5, 0.5], children: before(edge) ? [{ leaf }, n] : [n, { leaf }] };
    }
    const i = n.children.findIndex((c) => isLeaf(c) && c.leaf === target);
    if (i >= 0 && n.dir === dir) {
      const half = n.sizes[i] / 2;
      const at = before(edge) ? i : i + 1;
      const children = [...n.children];
      const sizes = [...n.sizes];
      sizes[i] = half;
      children.splice(at, 0, { leaf });
      sizes.splice(at, 0, half);
      return { dir, sizes, children };
    }
    return { ...n, children: n.children.map(walk) };
  };
  return normalize(walk(tree))!;
}

export function remove(tree: Node, leaf: string): Node | null {
  return normalize(tree, (id) => id !== leaf);
}

/** Take leaf out of its place and put it on the edge of target. */
export function move(tree: Node, leaf: string, target: string, edge: Edge): Node {
  if (leaf === target || !leaves(tree).includes(leaf)) return tree;
  const rest = remove(tree, leaf);
  return rest ? insert(rest, target, leaf, edge) : tree;
}

/** Turn the group that holds leaf from side by side to stacked, or back. Without leaf, the outer group turns. */
export function rotate(tree: Node, leaf?: string): Node {
  if (isLeaf(tree)) return tree;
  const flip = (n: Node & { dir: Dir }): Node => ({ ...n, dir: n.dir === "row" ? "col" : "row" });
  const holds = (n: Node) => !isLeaf(n) && n.children.some((c) => isLeaf(c) && c.leaf === leaf);
  const walk = (n: Node): Node => {
    if (isLeaf(n)) return n;
    if (holds(n)) return flip(n);
    return { ...n, children: n.children.map(walk) };
  };
  return normalize(leaf === undefined || !leaves(tree).includes(leaf) ? flip(tree) : walk(tree))!;
}

/** Path is the child indexes from the root to the group. */
export function setSizes(tree: Node, path: number[], sizes: number[]): Node {
  if (isLeaf(tree)) return tree;
  if (!path.length) return sizes.length === tree.children.length ? { ...tree, sizes: fractions(sizes) } : tree;
  const [i, ...rest] = path;
  if (!tree.children[i]) return tree;
  return { ...tree, children: tree.children.map((c, j) => (j === i ? setSizes(c, rest, sizes) : c)) };
}

export function nodeAt(tree: Node, path: number[]): Node | undefined {
  let n: Node | undefined = tree;
  for (const i of path) n = n && !isLeaf(n) ? n.children[i] : undefined;
  return n;
}

export type Divider = { path: number[]; index: number; dir: Dir; group: Rect; at: number };

/** Where each leaf goes, and where the lines between them go, as fractions of the whole area. */
export function layout(tree: Node, area: Rect = { x: 0, y: 0, w: 1, h: 1 }) {
  const panes: (Rect & { id: string })[] = [];
  const dividers: Divider[] = [];
  const walk = (n: Node, r: Rect, path: number[]) => {
    if (isLeaf(n)) return void panes.push({ id: n.leaf, ...r });
    let offset = 0;
    n.children.forEach((c, i) => {
      const s = n.sizes[i];
      const sub = n.dir === "row" ? { x: r.x + offset * r.w, y: r.y, w: s * r.w, h: r.h } : { x: r.x, y: r.y + offset * r.h, w: r.w, h: s * r.h };
      offset += s;
      if (i < n.children.length - 1) dividers.push({ path, index: i, dir: n.dir, group: r, at: offset });
      walk(c, sub, [...path, i]);
    });
  };
  walk(tree, area, []);
  return { panes, dividers };
}

export type Way = "left" | "right" | "up" | "down";

/** The leaf next to id in a direction: the nearest one that lines up with it, preferring the one across from its middle. */
export function neighbor(tree: Node, id: string, way: Way): string | null {
  const { panes } = layout(tree);
  const r = panes.find((p) => p.id === id);
  if (!r) return null;
  const eps = 1e-6;
  const across = way === "left" || way === "right";
  const overlap = (p: Rect) => (across ? Math.min(r.y + r.h, p.y + p.h) - Math.max(r.y, p.y) : Math.min(r.x + r.w, p.x + p.w) - Math.max(r.x, p.x));
  const gap = (p: Rect) =>
    way === "left" ? r.x - (p.x + p.w) : way === "right" ? p.x - (r.x + r.w) : way === "up" ? r.y - (p.y + p.h) : p.y - (r.y + r.h);
  const mid = across ? r.y + r.h / 2 : r.x + r.w / 2;
  const holdsMid = (p: Rect) => (across ? p.y <= mid && mid <= p.y + p.h : p.x <= mid && mid <= p.x + p.w);
  const candidates = panes.filter((p) => p.id !== id && gap(p) > -eps && overlap(p) > eps);
  candidates.sort((a, b) => gap(a) - gap(b) || Number(holdsMid(b)) - Number(holdsMid(a)) || overlap(b) - overlap(a));
  return candidates[0]?.id ?? null;
}

/** Which edge of a rectangle a point is nearest, by its diagonals. x and y are fractions of the rectangle. */
export function edgeAt(x: number, y: number): Edge {
  const dx = x - 0.5;
  const dy = y - 0.5;
  if (Math.abs(dx) >= Math.abs(dy)) return dx < 0 ? "left" : "right";
  return dy < 0 ? "top" : "bottom";
}
