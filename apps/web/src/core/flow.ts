/**
 * FLOWCHART helpers on the device: editing the step tree (pure, every edit
 * returns a new flow) and FOLLOW mode (going through it one step at a time).
 */
import { BRANCHES_OF, type Flow, type FlowBranch, type FlowFollow, type FlowFrame, type FlowKind, type FlowNode } from "@pm/shared";

export const EMPTY_FLOW: Flow = { nodes: [] };

/** A short id, unique enough inside one flowchart. */
export function newStepId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(36).padStart(2, "0")).join("").slice(0, 12);
}

export function newNode(kind: FlowKind, text = ""): FlowNode {
  return { id: newStepId(), kind, text };
}

// ───────────── where a list is ─────────────

/** A list in the tree: the outer list (node null) or a node's branch. */
export interface ListRef {
  node: string | null;
  branch: FlowBranch | "root";
}
export const ROOT: ListRef = { node: null, branch: "root" };

export function findNode(nodes: readonly FlowNode[], id: string): FlowNode | null {
  for (const n of nodes) {
    if (n.id === id) return n;
    for (const b of BRANCHES_OF[n.kind]) {
      const hit = findNode(n[b] ?? [], id);
      if (hit) return hit;
    }
  }
  return null;
}

/** The nodes of a list (null if the list is not there). */
export function listAt(flow: Flow, ref: ListRef): FlowNode[] | null {
  if (ref.node === null) return ref.branch === "root" ? flow.nodes : null;
  const n = findNode(flow.nodes, ref.node);
  if (!n || ref.branch === "root" || !BRANCHES_OF[n.kind].includes(ref.branch)) return null;
  return n[ref.branch] ?? [];
}

/** The list holding node `id`, and its place there. */
export function parentOf(flow: Flow, id: string): { ref: ListRef; index: number } | null {
  const walk = (nodes: readonly FlowNode[], ref: ListRef): { ref: ListRef; index: number } | null => {
    for (const [i, n] of nodes.entries()) {
      if (n.id === id) return { ref, index: i };
      for (const b of BRANCHES_OF[n.kind]) {
        const hit = walk(n[b] ?? [], { node: n.id, branch: b });
        if (hit) return hit;
      }
    }
    return null;
  };
  return walk(flow.nodes, ROOT);
}

// ───────────── edits (pure) ─────────────

/** `fn` applied to the node `id` wherever it is. */
function mapNodes(nodes: readonly FlowNode[], id: string, fn: (n: FlowNode) => FlowNode): FlowNode[] {
  return nodes.map((n) => {
    if (n.id === id) return fn(n);
    let next = n;
    for (const b of BRANCHES_OF[n.kind]) {
      const list = n[b];
      if (list && list.length) {
        const mapped = mapNodes(list, id, fn);
        if (mapped.some((m, i) => m !== list[i])) next = { ...next, [b]: mapped };
      }
    }
    return next;
  });
}

/** `fn` applied to a list (the outer list or a node's branch). */
function mapList(flow: Flow, ref: ListRef, fn: (list: FlowNode[]) => FlowNode[]): Flow {
  if (ref.node === null) return { ...flow, nodes: fn([...flow.nodes]) };
  const branch = ref.branch as FlowBranch;
  return { ...flow, nodes: mapNodes(flow.nodes, ref.node, (n) => ({ ...n, [branch]: fn([...(n[branch] ?? [])]) })) };
}

export function updateNode(flow: Flow, id: string, patch: Partial<FlowNode>): Flow {
  return { ...flow, nodes: mapNodes(flow.nodes, id, (n) => ({ ...n, ...patch })) };
}

/** Put `node` into a list at `index` (default: the end). */
export function insertNode(flow: Flow, ref: ListRef, node: FlowNode, index?: number): Flow {
  return mapList(flow, ref, (list) => {
    list.splice(index === undefined ? list.length : Math.max(0, Math.min(index, list.length)), 0, node);
    return list;
  });
}

/** Insert right after node `afterId`, in the same list. */
export function insertAfter(flow: Flow, afterId: string, node: FlowNode): Flow {
  const at = parentOf(flow, afterId);
  return at ? insertNode(flow, at.ref, node, at.index + 1) : insertNode(flow, ROOT, node);
}

export function removeNode(flow: Flow, id: string): Flow {
  const at = parentOf(flow, id);
  if (!at) return flow;
  return mapList(flow, at.ref, (list) => list.filter((n) => n.id !== id));
}

/** Move a node up (-1) or down (+1) within its list. */
export function shiftNode(flow: Flow, id: string, by: -1 | 1): Flow {
  const at = parentOf(flow, id);
  if (!at) return flow;
  return mapList(flow, at.ref, (list) => {
    const to = at.index + by;
    if (to < 0 || to >= list.length) return list;
    const [n] = list.splice(at.index, 1);
    list.splice(to, 0, n!);
    return list;
  });
}

/** Change what a node is; its lists that the new kind can't hold are dropped. */
export function changeKind(flow: Flow, id: string, kind: FlowKind): Flow {
  return {
    ...flow,
    nodes: mapNodes(flow.nodes, id, (n) => {
      const { sub, yes, no, body, times, linkTaskId, ...rest } = n;
      const next: FlowNode = { ...rest, kind };
      if (kind === "step") Object.assign(next, sub ? { sub } : {}, linkTaskId ? { linkTaskId } : {});
      if (kind === "decision") Object.assign(next, yes ? { yes } : {}, no ? { no } : {});
      if (kind === "loop") Object.assign(next, body ? { body } : {}, times ? { times } : {});
      return next;
    }),
  };
}

/** Every box back to its automatic place in the drawing. */
export function tidy(flow: Flow): Flow {
  const strip = (nodes: readonly FlowNode[]): FlowNode[] =>
    nodes.map((n) => {
      const { dx: _x, dy: _y, ...rest } = n;
      const out: FlowNode = { ...rest };
      for (const b of BRANCHES_OF[n.kind]) if (n[b]) out[b] = strip(n[b]!);
      return out;
    });
  return { ...flow, nodes: strip(flow.nodes) };
}

/** A copy for another task: fresh ids, nothing moved, links kept. */
export function copyFlow(flow: Flow): Flow {
  const copy = (nodes: readonly FlowNode[]): FlowNode[] =>
    nodes.map((n) => {
      const out: FlowNode = { ...n, id: newStepId() };
      for (const b of BRANCHES_OF[n.kind]) if (n[b]) out[b] = copy(n[b]!);
      return out;
    });
  return { nodes: copy(tidy(flow).nodes) };
}

/** Steps with no text are fine while editing; saved they show as "(untitled)". */
export const nodeLabel = (n: FlowNode): string => n.text.trim() || "(untitled)";

/** What a loop says in the chart and in Follow. */
export function loopLabel(n: FlowNode): string {
  const what = n.text.trim();
  if (n.times) return what ? `Repeat ${n.times}×: ${what}` : `Repeat ${n.times} times`;
  return what ? `Repeat until ${what}` : "Repeat until done";
}

export function countNodes(nodes: readonly FlowNode[]): number {
  return nodes.reduce((sum, n) => sum + 1 + BRANCHES_OF[n.kind].reduce((s, b) => s + countNodes(n[b] ?? []), 0), 0);
}

export const hasFlow = (flow: Flow | null | undefined): boolean => !!flow && flow.nodes.length > 0;

// ───────────── FOLLOW ─────────────

/** The start (frames stamped with their step only once moved). */
export const START: FlowFollow = { frames: [{ node: null, branch: "root", index: 0 }] };

/** What Follow shows now. */
export type FollowView =
  | { kind: "node"; node: FlowNode; path: FlowNode[] }
  | { kind: "loopEnd"; loop: FlowNode; round: number; path: FlowNode[] }
  | { kind: "finished" };

/** The list of a frame and the node holding it, or null if the flowchart no longer has it. */
function frameList(flow: Flow, frames: readonly FlowFrame[], i: number): FlowNode[] | null {
  const f = frames[i]!;
  if (i === 0) return f.node === null && f.branch === "root" ? flow.nodes : null;
  const parent = frameList(flow, frames, i - 1);
  const holder = parent?.[frames[i - 1]!.index];
  if (!holder || holder.id !== f.node || f.branch === "root" || !BRANCHES_OF[holder.kind].includes(f.branch)) return null;
  return holder[f.branch] ?? [];
}

/** The saved place, or the start if the flowchart changed under it (the step was deleted). */
export function validFollow(flow: Flow, follow: FlowFollow | null | undefined): FlowFollow {
  if (!follow || atStart(follow)) return START;
  const frames = follow.frames.map((f) => ({ ...f }));
  for (let i = 0; i < frames.length; i++) {
    const list = frameList(flow, frames, i);
    const f = frames[i]!;
    if (!list) return START;
    if (f.step) {
      // Steps added or moved around it: find it again in its list; gone: the start.
      const at = list.findIndex((n) => n.id === f.step);
      if (at < 0) return START;
      f.index = at;
    } else if (f.index !== list.length || i < frames.length - 1) return START; // a finished list stays finished
  }
  return normalize(flow, { frames });
}

/** Leave finished sub-step lists and branches (back to the step after them). */
function normalize(flow: Flow, follow: FlowFollow): FlowFollow {
  const frames = follow.frames.map((f) => ({ ...f }));
  for (;;) {
    const top = frames.at(-1)!;
    const list = frameList(flow, frames, frames.length - 1) ?? [];
    if (top.index < list.length || frames.length === 1 || top.branch === "body") break;
    frames.pop();
    frames.at(-1)!.index++;
  }
  return stamp(flow, { frames });
}

/** Each frame notes the id of its step. */
function stamp(flow: Flow, follow: FlowFollow): FlowFollow {
  return {
    frames: follow.frames.map((f, i) => {
      const { step: _, ...rest } = f;
      const id = frameList(flow, follow.frames, i)?.[f.index]?.id;
      return id ? { ...rest, step: id } : rest;
    }),
  };
}

export function followView(flow: Flow, follow: FlowFollow): FollowView {
  const frames = follow.frames;
  const list = frameList(flow, frames, frames.length - 1) ?? [];
  const top = frames.at(-1)!;
  const path = frames.slice(0, -1).map((_, i) => frameList(flow, frames, i)![frames[i]!.index]!);
  if (top.index < list.length) return { kind: "node", node: list[top.index]!, path };
  if (top.branch === "body") return { kind: "loopEnd", loop: path.at(-1)!, round: (top.round ?? 0) + 1, path: path.slice(0, -1) };
  return { kind: "finished" };
}

const push = (flow: Flow, follow: FlowFollow, node: FlowNode, branch: FlowBranch): FlowFollow => {
  const frames = [...follow.frames.map((f) => ({ ...f })), { node: node.id, branch, index: 0, ...(branch === "body" ? { round: 0 } : {}) }];
  return normalize(flow, { frames });
};

const skip = (flow: Flow, follow: FlowFollow): FlowFollow => {
  const frames = follow.frames.map((f) => ({ ...f }));
  frames.at(-1)!.index++;
  return normalize(flow, { frames });
};

/** Next on a step (into its sub-steps if it has any) or Start on a loop. */
export function followNext(flow: Flow, follow: FlowFollow): FlowFollow {
  const v = followView(flow, follow);
  if (v.kind !== "node" || v.node.kind === "decision") return follow;
  const n = v.node;
  if (n.kind === "step" && n.sub?.length) return push(flow, follow, n, "sub");
  if (n.kind === "loop" && n.body?.length) return push(flow, follow, n, "body");
  return skip(flow, follow);
}

/** Yes or No on a decision. */
export function followAnswer(flow: Flow, follow: FlowFollow, answer: "yes" | "no"): FlowFollow {
  const v = followView(flow, follow);
  if (v.kind !== "node" || v.node.kind !== "decision") return follow;
  return v.node[answer]?.length ? push(flow, follow, v.node, answer) : skip(flow, follow);
}

/** At the end of a loop's steps: go round again. */
export function followAgain(flow: Flow, follow: FlowFollow): FlowFollow {
  if (followView(flow, follow).kind !== "loopEnd") return follow;
  const frames = follow.frames.map((f) => ({ ...f }));
  const top = frames.at(-1)!;
  top.index = 0;
  top.round = (top.round ?? 0) + 1;
  return stamp(flow, { frames });
}

/** At the end of a loop's steps: leave the loop. */
export function followDone(flow: Flow, follow: FlowFollow): FlowFollow {
  if (followView(flow, follow).kind !== "loopEnd") return follow;
  const frames = follow.frames.slice(0, -1).map((f) => ({ ...f }));
  frames.at(-1)!.index++;
  return normalize(flow, { frames });
}

/** For a "repeat N times" loop: rounds left after this one (null = repeat until). */
export function roundsLeft(loop: FlowNode, round: number): number | null {
  return loop.times ? Math.max(0, loop.times - round) : null;
}

export function atStart(follow: FlowFollow): boolean {
  return follow.frames.length === 1 && follow.frames[0]!.index === 0;
}
