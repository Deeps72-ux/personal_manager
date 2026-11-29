/**
 * A task's FLOWCHART: the steps to carry it out, opened by double-clicking
 * (double-tapping) the task card in TASKS or PRIORITY. Shown nowhere else.
 *
 * A flowchart is a structured tree, so it can be edited as a step list and
 * drawn automatically:
 *   - step:     an action; may hold a note, a link to another task, and its
 *               own smaller list of sub-steps (`sub`);
 *   - decision: a yes/no question with a `yes` and a `no` branch;
 *   - loop:     `body` repeated `times` times, or (no `times`) until the
 *               condition in `text` holds.
 * `dx`/`dy`: how far the box was dragged from its automatic place in the
 * drawing (missing = not moved; "Tidy" clears them).
 *
 * FOLLOW: where the user is when going through the flowchart one step at
 * a time. A stack of frames: the outer list first, then each branch, loop
 * body or sub-step list entered. `index` = the step shown in that list
 * (= its length: the list is finished); `round` = loop rounds done;
 * `step` = that step's id.
 */
import { z } from "zod";
import { isUuidV7 } from "./ids.ts";

const IdSchema = z.string().refine(isUuidV7, "must be a UUIDv7");

export const FLOW_LIMITS = {
  nodes: 500,
  depth: 10,
  text: 200,
  note: 2000,
  times: 999,
} as const;

export type FlowKind = "step" | "decision" | "loop";

export interface FlowNode {
  id: string;
  kind: FlowKind;
  text: string;
  note?: string | null | undefined;
  linkTaskId?: string | null | undefined;
  sub?: FlowNode[] | null | undefined;
  yes?: FlowNode[] | null | undefined;
  no?: FlowNode[] | null | undefined;
  times?: number | null | undefined;
  body?: FlowNode[] | null | undefined;
  dx?: number | null | undefined;
  dy?: number | null | undefined;
}

const Offset = z.number().min(-100_000).max(100_000).nullish();

export const FlowNodeSchema: z.ZodType<FlowNode> = z.lazy(() =>
  z.strictObject({
    id: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/, "bad step id"),
    kind: z.enum(["step", "decision", "loop"]),
    text: z.string().max(FLOW_LIMITS.text),
    note: z.string().max(FLOW_LIMITS.note).nullish(),
    linkTaskId: IdSchema.nullish(),
    sub: z.array(FlowNodeSchema).nullish(),
    yes: z.array(FlowNodeSchema).nullish(),
    no: z.array(FlowNodeSchema).nullish(),
    times: z.int().min(1).max(FLOW_LIMITS.times).nullish(),
    body: z.array(FlowNodeSchema).nullish(),
    dx: Offset,
    dy: Offset,
  }),
);

export interface Flow {
  nodes: FlowNode[];
}

/** The lists a node holds, by name. */
export type FlowBranch = "sub" | "yes" | "no" | "body";
export const BRANCHES_OF: Record<FlowKind, readonly FlowBranch[]> = {
  step: ["sub"],
  decision: ["yes", "no"],
  loop: ["body"],
};

/** Every node, depth-first, with its depth (0 = the outer list). */
export function flowNodes(nodes: readonly FlowNode[], depth = 0): { node: FlowNode; depth: number }[] {
  const out: { node: FlowNode; depth: number }[] = [];
  for (const node of nodes) {
    out.push({ node, depth });
    for (const b of BRANCHES_OF[node.kind]) out.push(...flowNodes(node[b] ?? [], depth + 1));
  }
  return out;
}

export const FlowSchema = z
  .strictObject({ nodes: z.array(FlowNodeSchema) })
  .superRefine((f, ctx) => {
    const all = flowNodes(f.nodes);
    if (all.length > FLOW_LIMITS.nodes) ctx.addIssue({ code: "custom", message: `at most ${FLOW_LIMITS.nodes} steps` });
    if (all.some((n) => n.depth >= FLOW_LIMITS.depth)) ctx.addIssue({ code: "custom", message: `at most ${FLOW_LIMITS.depth} levels deep` });
    if (new Set(all.map((n) => n.node.id)).size !== all.length) ctx.addIssue({ code: "custom", message: "step ids must be unique" });
  }) as z.ZodType<Flow>;

export const FlowFrameSchema = z.strictObject({
  /** The node whose list this is (null = the outer list). */
  node: z.string().max(32).nullable(),
  branch: z.enum(["root", "sub", "yes", "no", "body"]),
  index: z.int().min(0).max(FLOW_LIMITS.nodes),
  round: z.int().min(0).max(FLOW_LIMITS.times).nullish(),
  /** The id of the step at `index` (missing = the list is finished): an edit that removed it is noticed. */
  step: z.string().max(32).nullish(),
});
export type FlowFrame = z.infer<typeof FlowFrameSchema>;

export const FlowFollowSchema = z.strictObject({
  frames: z.array(FlowFrameSchema).min(1).max(FLOW_LIMITS.depth + 1),
});
export type FlowFollow = z.infer<typeof FlowFollowSchema>;
