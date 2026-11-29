/**
 * Task FLOWCHARTS: editing the step tree, the automatic drawing, FOLLOW
 * (one step at a time, decisions, loops, sub-steps, a saved place that
 * survives edits or goes back to the start), and saving/syncing.
 */
import { describe, expect, it } from "vitest";
import { FlowFollowSchema, FlowSchema, type Flow, type FlowFollow, type FlowNode } from "@pm/shared";
import { MemoryStore } from "../src/adapters/memory-store.ts";
import { FlowActions, TaskActions } from "../src/core/actions.ts";
import {
  START,
  changeKind,
  copyFlow,
  followAgain,
  followAnswer,
  followDone,
  followNext,
  followView,
  insertAfter,
  insertNode,
  removeNode,
  shiftNode,
  tidy,
  updateNode,
  validFollow,
} from "../src/core/flow.ts";
import { layoutFlow, wrap } from "../src/core/flow-layout.ts";

const step = (id: string, extra: Partial<FlowNode> = {}): FlowNode => ({ id, kind: "step", text: id, ...extra });
const decision = (id: string, yes: FlowNode[], no: FlowNode[]): FlowNode => ({ id, kind: "decision", text: `${id}?`, yes, no });
const loop = (id: string, body: FlowNode[], times?: number): FlowNode => ({ id, kind: "loop", text: id, body, ...(times ? { times } : {}) });

/** Open laptop → Mail > 20? (yes: archive ×2 loop; no: —) → Report (sub: draft, send) → until done loop (check). */
const sample = (): Flow => ({
  nodes: [
    step("open"),
    decision("mail", [loop("archive", [step("one")], 2)], []),
    step("report", { sub: [step("draft"), step("send")] }),
    loop("inbox", [step("check")]),
  ],
});

/** What Follow shows, as a short string. */
const shown = (flow: Flow, f: FlowFollow) => {
  const v = followView(flow, f);
  return v.kind === "node" ? v.node.id : v.kind === "loopEnd" ? `end:${v.loop.id}#${v.round}` : "finished";
};

describe("editing the steps", () => {
  it("insert, nest, move, change kind, delete; the original is never changed", () => {
    const empty: Flow = { nodes: [] };
    let f = insertNode(empty, { node: null, branch: "root" }, step("a"));
    f = insertAfter(f, "a", step("b"));
    f = insertNode(f, { node: null, branch: "root" }, step("c"), 0);
    expect(f.nodes.map((n) => n.id)).toEqual(["c", "a", "b"]);
    expect(empty.nodes).toEqual([]);

    f = changeKind(f, "a", "decision");
    f = insertNode(f, { node: "a", branch: "yes" }, step("y1"));
    f = insertAfter(f, "y1", step("y2"));
    expect(f.nodes[1]).toMatchObject({ kind: "decision", yes: [{ id: "y1" }, { id: "y2" }] });
    f = shiftNode(f, "y2", -1);
    expect(f.nodes[1]!.yes!.map((n) => n.id)).toEqual(["y2", "y1"]);
    f = shiftNode(f, "c", -1); // already first: unchanged
    expect(f.nodes[0]!.id).toBe("c");

    // A decision turned into a step drops its branches.
    const asStep = changeKind(f, "a", "step");
    expect(asStep.nodes[1]).toEqual({ id: "a", kind: "step", text: "a" });

    f = updateNode(f, "y1", { text: "Archive", note: "oldest first" });
    expect(f.nodes[1]!.yes![1]).toMatchObject({ text: "Archive", note: "oldest first" });
    f = removeNode(f, "a");
    expect(f.nodes.map((n) => n.id)).toEqual(["c", "b"]);
  });

  it("tidy clears moved boxes; a copy gets fresh ids and keeps links", () => {
    const f: Flow = { nodes: [step("a", { dx: 30, dy: -4, linkTaskId: "x", sub: [step("s", { dx: 1 })] })] };
    expect(tidy(f).nodes[0]).toEqual({ id: "a", kind: "step", text: "a", linkTaskId: "x", sub: [{ id: "s", kind: "step", text: "s" }] });
    const c = copyFlow(f);
    expect(c.nodes[0]!.id).not.toBe("a");
    expect(c.nodes[0]!.sub![0]!.id).not.toBe("s");
    expect(c.nodes[0]).toMatchObject({ text: "a", linkTaskId: "x" });
    expect(c.nodes[0]!.dx).toBeUndefined();
  });

  it("the schema refuses duplicate ids and too many levels", () => {
    expect(FlowSchema.safeParse(sample()).success).toBe(true);
    expect(FlowSchema.safeParse({ nodes: [step("a"), step("a")] }).success).toBe(false);
    let deep: FlowNode = step("d0");
    for (let i = 1; i <= 10; i++) deep = step(`d${i}`, { sub: [deep] });
    expect(FlowSchema.safeParse({ nodes: [deep] }).success).toBe(false);
  });
});

describe("the drawing", () => {
  it("Start, every box, End; decisions and loops get their labelled arrows", () => {
    const l = layoutFlow(sample().nodes);
    const ids = l.boxes.map((b) => b.id);
    expect(ids).toEqual(expect.arrayContaining([":start", ":end", "open", "mail", "archive", "one", "report", "inbox", "check"]));
    // Sub-steps are not drawn inline: the step opens them as their own chart.
    expect(ids).not.toContain("draft");
    expect(l.edges.map((e) => e.label).filter(Boolean).sort()).toEqual(["No", "Yes", "again", "again", "done", "done"]);
    // Top to bottom.
    const y = (id: string) => l.boxes.find((b) => b.id === id)!.y;
    expect(y(":start")).toBeLessThan(y("open"));
    expect(y("open")).toBeLessThan(y("mail"));
    expect(y("report")).toBeLessThan(y("inbox"));
    expect(y("inbox")).toBeLessThan(y(":end"));
    // Yes on the left of the question.
    const box = (id: string) => l.boxes.find((b) => b.id === id)!;
    expect(box("archive").x + box("archive").w / 2).toBeLessThan(box("mail").x + box("mail").w / 2);
  });

  it("a moved box keeps its offset; long text wraps", () => {
    const plain = layoutFlow([step("a"), step("b")]);
    const moved = layoutFlow([step("a"), step("b", { dx: 40, dy: 10 })]);
    const b = (l: typeof plain) => l.boxes.find((x) => x.id === "b")!;
    expect(b(moved).x - b(plain).x).toBe(40);
    expect(b(moved).y - b(plain).y).toBe(10);
    expect(wrap("write the weekly report for the whole team")).toEqual(["write the weekly report", "for the whole team"]);
    expect(wrap("")).toEqual([""]);
  });
});

describe("FOLLOW", () => {
  it("goes step by step: yes into a counted loop, sub-steps, an until-loop, finished", () => {
    const flow = sample();
    let f = START;
    const path: string[] = [shown(flow, f)];
    const go = (next: FlowFollow) => {
      f = FlowFollowSchema.parse(next);
      path.push(shown(flow, f));
    };
    go(followNext(flow, f)); // open → mail?
    go(followAnswer(flow, f, "yes")); // → archive loop
    go(followNext(flow, f)); // start round 1 → one
    go(followNext(flow, f)); // end of round 1
    expect(followView(flow, f)).toMatchObject({ kind: "loopEnd", round: 1 });
    go(followAgain(flow, f)); // round 2 → one
    go(followNext(flow, f)); // end of round 2
    go(followDone(flow, f)); // leaves loop and the yes branch → report
    go(followNext(flow, f)); // into sub-steps → draft
    expect(followView(flow, f)).toMatchObject({ kind: "node", path: [{ id: "report" }] });
    go(followNext(flow, f)); // send
    go(followNext(flow, f)); // back out → inbox loop
    go(followNext(flow, f)); // check
    go(followNext(flow, f)); // end of round 1
    go(followDone(flow, f)); // finished
    expect(path).toEqual([
      "open",
      "mail",
      "archive",
      "one",
      "end:archive#1",
      "one",
      "end:archive#2",
      "report",
      "draft",
      "send",
      "inbox",
      "check",
      "end:inbox#1",
      "finished",
    ]);
  });

  it("No on a decision with nothing to do for no goes straight on", () => {
    const flow = sample();
    const atMail = followNext(flow, START);
    expect(shown(flow, followAnswer(flow, atMail, "no"))).toBe("report");
    // Only answers work on a question; Next does nothing there.
    expect(followNext(flow, atMail)).toBe(atMail);
  });

  it("a saved place survives edits elsewhere; if its step was deleted, back to the start", () => {
    const flow = sample();
    let f = followNext(flow, START);
    f = followAnswer(flow, f, "yes");
    f = followNext(flow, f); // inside the archive loop, at "one"
    const edited = insertNode(flow, { node: null, branch: "root" }, step("new"), 4); // added at the end
    expect(shown(edited, validFollow(edited, f))).toBe("one");
    // A step added before it, or it moved: Follow finds it again.
    const before = insertNode(flow, { node: null, branch: "root" }, step("first"), 0);
    expect(shown(before, validFollow(before, f))).toBe("one");
    const atReport = followNext(flow, followAnswer(flow, followNext(flow, START), "no"));
    expect(shown(flow, atReport)).toBe("draft");
    const moved = shiftNode(flow, "report", -1);
    expect(shown(moved, validFollow(moved, atReport))).toBe("draft");
    expect(validFollow(removeNode(flow, "one"), f)).toEqual(START);
    expect(validFollow(removeNode(flow, "archive"), f)).toEqual(START);
    expect(validFollow(flow, null)).toEqual(START);
  });
});

describe("FlowActions", () => {
  const setup = async () => {
    const store = new MemoryStore();
    const sync = { requestSync: () => undefined };
    const tasks = new TaskActions({ store, sync });
    const flows = new FlowActions({ store, sync });
    const t = await tasks.create({ title: "Report" });
    const get = async () => (await store.listTasks()).find((x) => x.id === t.id)!;
    const ops = async () => (await store.listOutbox()).map((c) => c.op);
    return { store, tasks, flows, t, get, ops };
  };

  it("saves the flowchart once per change; no steps = no flowchart", async () => {
    const app = await setup();
    await app.flows.save(app.t.id, sample());
    await app.flows.save(app.t.id, sample()); // unchanged: nothing recorded
    expect((await app.get()).flow).toEqual(sample());
    await app.flows.save(app.t.id, { nodes: [] });
    expect((await app.get()).flow).toBeUndefined();
    expect((await app.ops()).filter((o) => o === "setTaskFlow")).toHaveLength(2);
    await expect(app.flows.save(app.t.id, { nodes: [step("a"), step("a")] })).rejects.toThrow("unique");
  });

  it("keeps where Follow is; an edit that deletes that step resets it; deleting the task deletes both", async () => {
    const app = await setup();
    const flow = sample();
    await app.flows.save(app.t.id, flow);
    const at = followAnswer(flow, followNext(flow, START), "yes");
    await app.flows.follow(app.t.id, at);
    expect((await app.get()).follow).toEqual(at);
    await app.flows.save(app.t.id, insertNode(flow, { node: null, branch: "root" }, step("z")));
    expect((await app.get()).follow).toEqual(at);
    await app.flows.save(app.t.id, removeNode(flow, "archive"));
    expect((await app.get()).follow).toBeUndefined();
    await app.flows.follow(app.t.id, START); // the start is not stored
    expect((await app.ops()).filter((o) => o === "setTaskFollow")).toHaveLength(2);

    await app.tasks.remove(app.t.id);
    expect(await app.store.listTasks()).toEqual([]);
  });
});
