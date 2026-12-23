/** Functions use their ids. An indirect call goes through a node for its
 * number of explicit arguments. Sharing that node keeps the graph linear
 * even when many closure values can reach many call sites. */
type Vertex = string | number;
type Edges = Map<Vertex, Set<Vertex>>;

/** A cycle of direct calls can use ordinary Wasm return_call. A cycle that
 * crosses a boxed dispatch adapter also needs a tail transfer through the
 * adapter. Otherwise each step retains a native caller to unbox its answer. */
export class CallGraph {
  private readonly callees: Edges = new Map();
  private readonly callers: Edges = new Map();
  private readonly indirect: [string, Vertex][] = [];
  private readonly transfers = new Set<Vertex>();

  edge(from: Vertex, to: Vertex) {
    add(this.callees, from, to);
    add(this.callers, to, from);
  }

  dispatch(from: string, to: Vertex) {
    this.edge(from, to);
    this.indirect.push([from, to]);
  }

  transfer(id: string) {
    this.transfers.add(id);
  }

  solve(): ReadonlySet<Vertex> {
    if (this.indirect.length) {
      const groups = components(this.callees, this.callers);
      for (const [caller, target] of this.indirect) {
        const unknown = typeof target === "number" && !this.callees.has(target);
        if (unknown || groups.get(target) === groups.get(caller))
          this.transfers.add(target);
      }
    }
    // Set iteration visits newly reached callers once, even in a cycle.
    for (const target of this.transfers) {
      for (const caller of this.callers.get(target) ?? [])
        this.transfers.add(caller);
    }
    return this.transfers;
  }
}

function add(edges: Edges, key: Vertex, value: Vertex) {
  const group = edges.get(key) ?? new Set<Vertex>();
  group.add(value);
  edges.set(key, group);
}

/** Kosaraju's two walks use explicit worklists. Large source call graphs
 * therefore do not require deep recursion in the compiler itself. */
function components(callees: Edges, callers: Edges) {
  const visited = new Set<Vertex>();
  const order: Vertex[] = [];
  for (const root of callees.keys()) {
    if (visited.has(root)) continue;
    const stack: [Vertex, boolean][] = [[root, false]];
    while (stack.length) {
      const [id, leaving] = stack.pop()!;
      if (leaving) {
        order.push(id);
        continue;
      }
      if (visited.has(id)) continue;
      visited.add(id);
      stack.push([id, true]);
      for (const next of callees.get(id) ?? [])
        if (!visited.has(next)) stack.push([next, false]);
    }
  }
  const groups = new Map<Vertex, Vertex>();
  for (const root of order.reverse()) {
    if (groups.has(root)) continue;
    const pending = [root];
    while (pending.length) {
      const id = pending.pop()!;
      if (groups.has(id)) continue;
      groups.set(id, root);
      for (const caller of callers.get(id) ?? []) pending.push(caller);
    }
  }
  return groups;
}
