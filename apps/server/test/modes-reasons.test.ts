/** SYNC / ASYNC tasks, PRIORITY rows and DEVIATION reasons through the real SQLite adapter. */
import { describe, expect, it } from "vitest";
import { uuidv7 } from "@pm/shared";
import { ch, log, newUser, task, testContainer } from "./helpers.ts";

describe("modes, rows and reasons", () => {
  it("setTaskMode, setTaskRow and setLogReason are stored and pulled; unset fields stay out of the rows", async () => {
    const c = testContainer();
    const { userId } = await newUser(c);
    const a = task("A");
    const reminder = task("Reason: B", { reasonLogId: uuidv7() });
    const entry = { ...log("2026-11-05", 60, "A"), mode: "async" as const };
    const plain = log("2026-11-05", 60, "B");
    const rowId = uuidv7();
    const results = await c.useCases.push.execute(userId, [
      ch({ op: "createTask", task: a }),
      ch({ op: "createTask", task: reminder }),
      ch({ op: "addTaskToList", taskId: a.id, rank: "a0" }),
      ch({ op: "setTaskMode", taskId: a.id, mode: "async" }),
      ch({ op: "setTaskRow", taskId: a.id, rowId }),
      ch({ op: "createLog", entry }),
      ch({ op: "createLog", entry: plain }),
      ch({ op: "setLogReason", logId: entry.id, reason: "a call" }),
    ]);
    expect(results.results.every((r) => r.status === "applied")).toBe(true);

    const snap = await c.useCases.pull.execute(userId, 0);
    expect(snap.upserts.tasks.find((t) => t.id === a.id)).toMatchObject({ mode: "async" });
    expect(snap.upserts.tasks.find((t) => t.id === reminder.id)).toMatchObject({ reasonLogId: reminder.reasonLogId });
    expect(snap.upserts.placements).toEqual([{ taskId: a.id, rank: "a0", queuedAt: null, rowId }]);
    expect(snap.upserts.logEntries.find((l) => l.id === entry.id)).toMatchObject({ mode: "async", reason: "a call" });
    // Older devices never see fields they don't know unless they are set.
    expect(Object.keys(snap.upserts.logEntries.find((l) => l.id === plain.id)!)).not.toContain("mode");
    expect(Object.keys(snap.upserts.logEntries.find((l) => l.id === plain.id)!)).not.toContain("reason");

    // Re-adding a task gives it a row of its own; a missing log's reason is ignored.
    await c.useCases.push.execute(userId, [ch({ op: "addTaskToList", taskId: a.id, rank: "a1" })]);
    expect((await c.useCases.pull.execute(userId, 0)).upserts.placements[0]!.rowId).toBeUndefined();
    const [missing] = (await c.useCases.push.execute(userId, [ch({ op: "setLogReason", logId: uuidv7(), reason: "x" })])).results;
    expect(missing).toMatchObject({ status: "ignored", reason: "notFound" });
  });
});
