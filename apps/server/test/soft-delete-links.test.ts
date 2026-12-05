/** SOFT DELETE, LOG → TASK links and the monthly ORPHAN clean-up. */
import { describe, expect, it } from "vitest";
import { uuidv7 } from "@pm/shared";
import { ORPHAN_CLEANUP_EVERY_MS } from "../src/application/sync/cleanup.ts";
import { ch, log, newUser, task, testContainer } from "./helpers.ts";

const folder = (name: string, parentId: string | null = null) => ({ id: uuidv7(), name, parentId, rank: "a0" });

describe("soft delete", () => {
  it("setTaskDeleted hides nothing on the server: the row stays, leaves the list, and comes back on restore", async () => {
    const c = testContainer();
    const { userId } = await newUser(c);
    const a = task("A");
    await c.useCases.push.execute(userId, [ch({ op: "createTask", task: a }), ch({ op: "addTaskToList", taskId: a.id, rank: "a0" })]);
    const [del] = (await c.useCases.push.execute(userId, [ch({ op: "setTaskDeleted", taskId: a.id, deletedAt: 1000 })])).results;
    expect(del).toMatchObject({ status: "applied" });

    let snap = await c.useCases.pull.execute(userId, 0);
    expect(snap.upserts.tasks).toEqual([expect.objectContaining({ id: a.id, deletedAt: 1000 })]);
    expect(snap.upserts.placements).toEqual([]);

    // A deleted card never goes back on the list; restoring first makes it possible.
    const [refused] = (await c.useCases.push.execute(userId, [ch({ op: "addTaskToList", taskId: a.id, rank: "a1" })])).results;
    expect(refused).toMatchObject({ status: "ignored", reason: "deleted" });
    await c.useCases.push.execute(userId, [ch({ op: "setTaskDeleted", taskId: a.id, deletedAt: null }), ch({ op: "addTaskToList", taskId: a.id, rank: "a1" })]);
    snap = await c.useCases.pull.execute(userId, 0);
    expect(Object.keys(snap.upserts.tasks[0]!)).not.toContain("deletedAt");
    expect(snap.upserts.placements.map((p) => p.taskId)).toEqual([a.id]);
  });

  it("setFolderDeleted keeps the folder row and takes its block off the list", async () => {
    const c = testContainer();
    const { userId } = await newUser(c);
    const f = folder("Work");
    await c.useCases.push.execute(userId, [ch({ op: "createFolder", folder: f }), ch({ op: "setFolderListRank", folderId: f.id, rank: "a0" })]);
    await c.useCases.push.execute(userId, [ch({ op: "setFolderDeleted", folderId: f.id, deletedAt: 5 })]);
    const [row] = (await c.useCases.pull.execute(userId, 0)).upserts.folders;
    expect(row).toMatchObject({ id: f.id, deletedAt: 5 });
    expect(row!.listRank).toBeUndefined();
  });
});

describe("log links and the monthly orphan clean-up", () => {
  it("a log keeps its links and frozen description; orphans go once a month, linked ones stay", async () => {
    const c = testContainer();
    const { userId } = await newUser(c);
    const parent = folder("Old");
    const child = folder("Older", parent.id);
    const linked = task("Linked", { folderId: child.id });
    const orphan = task("Orphan");
    const live = task("Live");
    const entry = { ...log("2026-11-05", 60, "Linked"), taskIds: [linked.id], taskDescription: "as it was" };
    await c.useCases.push.execute(userId, [
      ch({ op: "createFolder", folder: parent }),
      ch({ op: "createFolder", folder: child }),
      ch({ op: "createTask", task: linked }),
      ch({ op: "createTask", task: orphan }),
      ch({ op: "createTask", task: live }),
      ch({ op: "createLog", entry }),
      ch({ op: "setTaskDeleted", taskId: linked.id, deletedAt: 1 }),
      ch({ op: "setTaskDeleted", taskId: orphan.id, deletedAt: 1 }),
      ch({ op: "setFolderDeleted", folderId: child.id, deletedAt: 1 }),
      ch({ op: "setFolderDeleted", folderId: parent.id, deletedAt: 1 }),
    ]);
    expect((await c.useCases.pull.execute(userId, 0)).upserts.logEntries[0]).toMatchObject({ taskIds: [linked.id], taskDescription: "as it was" });

    let r = await c.useCases.cleanup.execute();
    expect(r).toMatchObject({ orphanTasks: 1, orphanFolders: 0 }); // the folders still hold the linked task
    let snap = await c.useCases.pull.execute(userId, 0);
    expect(snap.upserts.tasks.map((t) => t.title).sort()).toEqual(["Linked", "Live"]);

    // Not again within the month, even with a new orphan…
    await c.useCases.push.execute(userId, [ch({ op: "setTaskDeleted", taskId: live.id, deletedAt: 2 })]);
    c.clock.advanceDays(10);
    expect((await c.useCases.cleanup.execute()).orphanTasks).toBe(0);
    // …then a month later it goes. Once its log is gone, the linked task and its empty deleted folders go too.
    c.clock.now += ORPHAN_CLEANUP_EVERY_MS;
    await c.useCases.push.execute(userId, [ch({ op: "deleteLog", logId: entry.id })]);
    r = await c.useCases.cleanup.execute();
    expect(r).toMatchObject({ orphanTasks: 2, orphanFolders: 2 });
    snap = await c.useCases.pull.execute(userId, 0);
    expect(snap.upserts.tasks).toEqual([]);
    expect(snap.upserts.folders).toEqual([]);
  });

  it("a task named by a past priority list or a scheduled list is kept, so its link keeps working", async () => {
    const c = testContainer();
    const { userId } = await newUser(c);
    const listed = task("Listed");
    const scheduled = task("Scheduled");
    const orphan = task("Orphan");
    await c.useCases.push.execute(userId, [
      ch({ op: "createTask", task: listed }),
      ch({ op: "createTask", task: scheduled }),
      ch({ op: "createTask", task: orphan }),
      ch({ op: "recordPriority", snapshot: { id: uuidv7(10), at: 10, titles: ["Listed"], ranks: [1], taskIds: [listed.id], folderIds: [null], confirmed: true } }),
      ch({
        op: "saveSlot",
        slot: { id: uuidv7(20), startMs: 1_000, endMs: 2_000, list: { savedAt: 20, entries: [{ taskId: scheduled.id, title: "Scheduled", rank: 1, folderId: null }] } },
      }),
      ch({ op: "setTaskDeleted", taskId: listed.id, deletedAt: 1 }),
      ch({ op: "setTaskDeleted", taskId: scheduled.id, deletedAt: 1 }),
      ch({ op: "setTaskDeleted", taskId: orphan.id, deletedAt: 1 }),
    ]);
    expect((await c.useCases.cleanup.execute()).orphanTasks).toBe(1);
    const snap = await c.useCases.pull.execute(userId, 0);
    expect(snap.upserts.tasks.map((t) => t.title).sort()).toEqual(["Listed", "Scheduled"]);
  });
});
