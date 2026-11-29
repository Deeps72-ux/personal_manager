/** Task FLOWCHARTS on the server: saved and followed per task, reach other devices, go with the task. */
import { describe, expect, it } from "vitest";
import { PushRequestSchema } from "@pm/shared";
import { ch, newUser, task, testContainer } from "./helpers.ts";

const flow = {
  nodes: [
    { id: "s1", kind: "step" as const, text: "Open laptop", note: "charger too", dx: 12 },
    { id: "d1", kind: "decision" as const, text: "Mail > 20?", yes: [{ id: "l1", kind: "loop" as const, text: "archive", times: 3, body: [{ id: "s2", kind: "step" as const, text: "one" }] }], no: [] },
  ],
};
const follow = { frames: [{ node: null, branch: "root" as const, index: 1, step: "d1" }] };

describe("flowchart ops", () => {
  it("setTaskFlow / setTaskFollow are stored, pulled (snapshot and incremental), cleared, and deleted with the task", async () => {
    const c = testContainer();
    const { userId } = await newUser(c);
    const a = task("A");
    await c.useCases.push.execute(userId, [ch({ op: "createTask", task: a })]);
    const start = (await c.useCases.pull.execute(userId, 0)).cursor;
    expect((await c.useCases.pull.execute(userId, 0)).upserts.tasks[0]!.flow).toBeUndefined();

    const res = await c.useCases.push.execute(userId, [
      ch({ op: "setTaskFlow", taskId: a.id, flow }),
      ch({ op: "setTaskFollow", taskId: a.id, follow }),
    ]);
    expect(res.results.map((r) => r.status)).toEqual(["applied", "applied"]);
    const inc = await c.useCases.pull.execute(userId, start);
    expect(inc.upserts.tasks).toEqual([{ ...a, folderId: null, folderRank: null, folderTop: false, flow, follow }]);

    // No steps = no flowchart; Follow back at the start.
    await c.useCases.push.execute(userId, [
      ch({ op: "setTaskFlow", taskId: a.id, flow: { nodes: [] } }),
      ch({ op: "setTaskFollow", taskId: a.id, follow: null }),
    ]);
    const t = (await c.useCases.pull.execute(userId, 0)).upserts.tasks[0]!;
    expect(t.flow).toBeUndefined();
    expect(t.follow).toBeUndefined();

    await c.useCases.push.execute(userId, [ch({ op: "deleteTask", taskId: a.id })]);
    const late = await c.useCases.push.execute(userId, [ch({ op: "setTaskFlow", taskId: a.id, flow })]);
    expect(late.results[0]).toMatchObject({ status: "ignored", reason: "deleted" });
  });

  it("the push format refuses a flowchart with repeated step ids or a bad Follow place", () => {
    const a = task("A");
    const bad = { nodes: [flow.nodes[0]!, flow.nodes[0]!] };
    expect(PushRequestSchema.safeParse({ changes: [ch({ op: "setTaskFlow", taskId: a.id, flow })] }).success).toBe(true);
    expect(PushRequestSchema.safeParse({ changes: [{ ...ch({ op: "setTaskFlow", taskId: a.id, flow }), flow: bad }] }).success).toBe(false);
    expect(PushRequestSchema.safeParse({ changes: [{ ...ch({ op: "setTaskFollow", taskId: a.id, follow }), follow: { frames: [] } }] }).success).toBe(
      false,
    );
  });
});
