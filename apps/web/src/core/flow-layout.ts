/**
 * Draws a flowchart automatically: Start, the steps top to bottom, End.
 * A decision splits into Yes (left) and No (right) that join again below;
 * a loop's steps hang under it with an "again" arrow back up on the left
 * and a "done" arrow down the right. Sub-steps are not drawn inline: a
 * step shows how many it has and opens them as their own chart.
 *
 * Boxes the user dragged keep their offset (`dx`/`dy`); arrows stay
 * attached to the moved box (their middle points don't move).
 */
import type { FlowNode } from "@pm/shared";
import { loopLabel, nodeLabel } from "./flow.ts";

export const BOX_W = 200;
const LINE = 18;
const CHARS = 24;
const GAP_Y = 34;
const GAP_X = 36;
const MARGIN = 30;
const PILL_W = 96;
const PILL_H = 34;

export type Side = "top" | "bottom" | "left" | "right";

export interface Box {
  id: string;
  shape: "pill" | "step" | "decision" | "loop" | "join";
  x: number;
  y: number;
  w: number;
  h: number;
  lines: string[];
  node: FlowNode | null;
}

export interface Edge {
  from: { box: string; side: Side };
  to: { box: string; side: Side };
  via: { x: number; y: number }[];
  label?: string;
}

export interface Layout {
  boxes: Box[];
  edges: Edge[];
  width: number;
  height: number;
}

/** Text broken into lines of about CHARS characters. */
export function wrap(text: string, chars = CHARS): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (let w of words) {
    while (w.length > chars) {
      if (line) lines.push(line), (line = "");
      lines.push(w.slice(0, chars));
      w = w.slice(chars);
    }
    if (!line) line = w;
    else if (line.length + 1 + w.length <= chars) line += ` ${w}`;
    else lines.push(line), (line = w);
  }
  if (line) lines.push(line);
  return lines.length ? lines : [""];
}

const labelOf = (n: FlowNode) => (n.kind === "loop" ? `↻ ${loopLabel(n)}` : nodeLabel(n));
/** A step shows one more line for its extras (sub-steps, link, note). */
const hasExtras = (n: FlowNode) => n.kind === "step" && (!!n.sub?.length || !!n.linkTaskId || !!n.note?.trim());
const boxH = (n: FlowNode) => {
  const lines = wrap(labelOf(n)).length + (hasExtras(n) ? 1 : 0);
  return n.kind === "decision" ? Math.max(76, lines * LINE + 44) : lines * LINE + 22;
};
const boxW = (n: FlowNode) => (n.kind === "decision" ? BOX_W + 40 : BOX_W);

interface Size {
  w: number;
  h: number;
  /** Where the arrows come in and go out, from the left. */
  cx: number;
}

function measureList(nodes: readonly FlowNode[]): Size {
  if (!nodes.length) return { w: 0, h: 0, cx: 0 };
  let left = 0;
  let right = 0;
  let h = 0;
  for (const n of nodes) {
    const s = measure(n);
    left = Math.max(left, s.cx);
    right = Math.max(right, s.w - s.cx);
    h += s.h;
  }
  return { w: left + right, h: h + GAP_Y * (nodes.length - 1), cx: left };
}

function measure(n: FlowNode): Size {
  const w = boxW(n);
  const h = boxH(n);
  if (n.kind === "decision") {
    const y = measureList(n.yes ?? []);
    const no = measureList(n.no ?? []);
    const left = Math.max(y.w + GAP_X / 2, w / 2);
    const right = Math.max(no.w + GAP_X / 2, w / 2);
    return { w: left + right, h: h + GAP_Y + Math.max(y.h, no.h) + GAP_Y, cx: left };
  }
  if (n.kind === "loop" && n.body?.length) {
    const b = measureList(n.body);
    const cx = MARGIN + Math.max(b.cx, w / 2);
    return { w: cx + Math.max(b.w - b.cx, w / 2) + MARGIN, h: h + GAP_Y + b.h + GAP_Y, cx };
  }
  return { w, h, cx: w / 2 };
}

/** Where arrows meet a list: the box they enter, the box they leave. */
interface Ends {
  enter: string;
  exit: string;
}

class Builder {
  boxes: Box[] = [];
  edges: Edge[] = [];

  box(b: Omit<Box, "lines"> & { lines?: string[] }, dx = 0, dy = 0): string {
    this.boxes.push({ lines: [], ...b, x: b.x + dx, y: b.y + dy });
    return b.id;
  }

  /** A list with its arrows column at `cx`, top at `y`. Null if empty. */
  list(nodes: readonly FlowNode[], cx: number, y: number): Ends | null {
    let first: Ends | null = null;
    let prev: Ends | null = null;
    for (const n of nodes) {
      const s = measure(n);
      const ends = this.node(n, cx - s.cx, y);
      if (prev) this.edges.push({ from: { box: prev.exit, side: "bottom" }, to: { box: ends.enter, side: "top" }, via: [] });
      first ??= ends;
      prev = ends;
      y += s.h + GAP_Y;
    }
    return first && prev ? { enter: first.enter, exit: prev.exit } : null;
  }

  node(n: FlowNode, x: number, y: number): Ends {
    const s = measure(n);
    const w = boxW(n);
    const h = boxH(n);
    const cx = x + s.cx;
    const id = this.box(
      { id: n.id, shape: n.kind, x: cx - w / 2, y, w, h, node: n, lines: wrap(labelOf(n), n.kind === "decision" ? CHARS - 6 : CHARS) },
      n.dx ?? 0,
      n.dy ?? 0,
    );
    const midY = y + h / 2;

    if (n.kind === "decision") {
      const yes = measureList(n.yes ?? []);
      const no = measureList(n.no ?? []);
      const top = y + h + GAP_Y;
      const joinY = y + s.h;
      const join = this.box({ id: `${n.id}:join`, shape: "join", x: cx, y: joinY, w: 0, h: 0, node: null });
      const branch = (nodes: readonly FlowNode[], _size: Size, colCx: number, side: "left" | "right", label: string) => {
        const ends = this.list(nodes, colCx, top);
        if (ends) {
          this.edges.push({ from: { box: id, side }, to: { box: ends.enter, side: "top" }, via: [{ x: colCx, y: midY }], label });
          this.edges.push({ from: { box: ends.exit, side: "bottom" }, to: { box: join, side: "top" }, via: [{ x: colCx, y: joinY }] });
        } else {
          // Nothing in this branch: straight on to where both branches join.
          const colX = side === "left" ? cx - w / 2 - 14 : cx + w / 2 + 14;
          this.edges.push({
            from: { box: id, side },
            to: { box: join, side: "top" },
            via: [
              { x: colX, y: midY },
              { x: colX, y: joinY },
            ],
            label,
          });
        }
      };
      branch(n.yes ?? [], yes, cx - GAP_X / 2 - (yes.w - yes.cx), "left", "Yes");
      branch(n.no ?? [], no, cx + GAP_X / 2 + no.cx, "right", "No");
      return { enter: id, exit: join };
    }

    if (n.kind === "loop" && n.body?.length) {
      const top = y + h + GAP_Y;
      const ends = this.list(n.body, cx, top)!;
      const b = measureList(n.body);
      const bottom = top + b.h + GAP_Y / 2;
      const joinY = y + s.h;
      const join = this.box({ id: `${n.id}:join`, shape: "join", x: cx, y: joinY, w: 0, h: 0, node: null });
      this.edges.push({ from: { box: id, side: "bottom" }, to: { box: ends.enter, side: "top" }, via: [] });
      this.edges.push({
        from: { box: ends.exit, side: "bottom" },
        to: { box: id, side: "left" },
        via: [
          { x: cx, y: bottom },
          { x: x + 10, y: bottom },
          { x: x + 10, y: midY },
        ],
        label: "again",
      });
      this.edges.push({
        from: { box: id, side: "right" },
        to: { box: join, side: "top" },
        via: [
          { x: x + s.w - 10, y: midY },
          { x: x + s.w - 10, y: joinY - GAP_Y / 3 },
          { x: cx, y: joinY - GAP_Y / 3 },
        ],
        label: "done",
      });
      return { enter: id, exit: join };
    }
    return { enter: id, exit: id };
  }
}

/** The whole chart of a list of steps (the outer list, or one step's sub-steps). */
export function layoutFlow(nodes: readonly FlowNode[], startLabel = "Start", endLabel = "End"): Layout {
  const size = measureList(nodes);
  const cx = 24 + Math.max(size.cx, PILL_W / 2);
  const b = new Builder();
  b.box({ id: ":start", shape: "pill", x: cx - PILL_W / 2, y: 20, w: PILL_W, h: PILL_H, node: null, lines: [startLabel] });
  const top = 20 + PILL_H + GAP_Y;
  const ends = b.list(nodes, cx, top);
  const endY = ends ? top + size.h + GAP_Y : top;
  b.box({ id: ":end", shape: "pill", x: cx - PILL_W / 2, y: endY, w: PILL_W, h: PILL_H, node: null, lines: [endLabel] });
  if (ends) {
    b.edges.push({ from: { box: ":start", side: "bottom" }, to: { box: ends.enter, side: "top" }, via: [] });
    b.edges.push({ from: { box: ends.exit, side: "bottom" }, to: { box: ":end", side: "top" }, via: [] });
  } else {
    b.edges.push({ from: { box: ":start", side: "bottom" }, to: { box: ":end", side: "top" }, via: [] });
  }
  let width = cx + Math.max(size.w - size.cx, PILL_W / 2) + 24;
  let height = endY + PILL_H + 24;
  for (const box of b.boxes) {
    width = Math.max(width, box.x + box.w + 24);
    height = Math.max(height, box.y + box.h + 24);
  }
  return { boxes: b.boxes, edges: b.edges, width, height };
}

/** The point on a box's side where an arrow attaches. */
export function anchor(box: Box, side: Side): { x: number; y: number } {
  switch (side) {
    case "top":
      return { x: box.x + box.w / 2, y: box.y };
    case "bottom":
      return { x: box.x + box.w / 2, y: box.y + box.h };
    case "left":
      return { x: box.x, y: box.y + box.h / 2 };
    case "right":
      return { x: box.x + box.w, y: box.y + box.h / 2 };
  }
}
