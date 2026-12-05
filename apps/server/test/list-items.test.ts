/** The PRIORITY list's items on the server: task cards added and removed, FOLDER blocks, snapshots that say what each title was. */
import { describe, expect, it } from "vitest";
import { uuidv7 } from "@pm/shared";
import { ch, newUser, task, testContainer } from "./helpers.ts";

describe("list item ops", () => {
  it("a new task has no placement; addTaskToList / removeFromList put it on and take it off, and reach other devices", async () => {
    const c = testContainer();
    const { userId } = await newUser(c);
    const a = task("A");
    await c.useCases.push.execute(userId, [ch({ op: "createTask", task: a })]);
    let snap = await c.useCases.pull.execute(userId, 0);
    expect(snap.upserts.placements).toEqual([]);

    await c.useCases.push.execute(userId, [
      ch({ op: "addTaskToList", taskId: a.id, rank: "a0" }),
      ch({ op: "setTaskRank", taskId: a.id, userRank: 2 }),
      ch({ op: "queueTask", taskId: a.id, queuedAt: 5 }),
      ch({ op: "addTaskToList", taskId: a.id, rank: "Zz" }), // out of the queue, typed rank gone
    ]);
    snap = await c.useCases.pull.execute(userId, 0);
    expect(snap.upserts.placements).toEqual([{ taskId: a.id, rank: "Zz", queuedAt: null }]);

    const cursor = snap.cursor;
    const res = await c.useCases.push.execute(userId, [
      ch({ op: "removeFromList", taskId: a.id }),
      ch({ op: "removeFromList", taskId: a.id }), // resend: fine
    ]);
    expect(res.results.map((r) => r.status)).toEqual(["applied", "applied"]);
    const inc = await c.useCases.pull.execute(userId, cursor);
    expect(inc.deletes.placements).toEqual([a.id]);
    expect((await c.useCases.pull.execute(userId, 0)).upserts.tasks.map((t) => t.id)).toEqual([a.id]); // still a task

    await c.useCases.push.execute(userId, [ch({ op: "deleteTask", taskId: a.id })]);
    const late = await c.useCases.push.execute(userId, [ch({ op: "addTaskToList", taskId: a.id, rank: "a0" })]);
    expect(late.results[0]).toMatchObject({ status: "ignored", reason: "deleted" });
  });

  it("a folder block: list rank, typed rank (cleared by clearTaskRanks), off the list; snapshots keep task and folder ids", async () => {
    const c = testContainer();
    const { userId } = await newUser(c);
    const folder = { id: uuidv7(), name: "Work", parentId: null, rank: "a0" };
    await c.useCases.push.execute(userId, [
      ch({ op: "createFolder", folder }),
      ch({ op: "setFolderListRank", folderId: folder.id, rank: "a1" }),
      ch({ op: "setFolderUserRank", folderId: folder.id, userRank: 3 }),
    ]);
    const get = async () => (await c.useCases.pull.execute(userId, 0)).upserts.folders[0];
    expect(await get()).toMatchObject({ listRank: "a1", listUserRank: 3 });
    await c.useCases.push.execute(userId, [ch({ op: "clearTaskRanks" })]);
    expect((await get())!.listUserRank).toBeUndefined();
    await c.useCases.push.execute(userId, [
      ch({ op: "setFolderUserRank", folderId: folder.id, userRank: 2 }),
      ch({ op: "setFolderListRank", folderId: folder.id, rank: null }),
    ]);
    expect(await get()).toEqual({ ...folder, top: false });

    const t = task("A");
    const snapshot = {
      id: uuidv7(),
      at: 10,
      titles: ["Work", "A"],
      ranks: [1, 2],
      taskIds: [null, t.id],
      folderIds: [folder.id, null],
      confirmed: true,
    };
    await c.useCases.push.execute(userId, [ch({ op: "recordPriority", snapshot })]);
    expect((await c.useCases.pull.execute(userId, 0)).upserts.priorityHistory).toEqual([snapshot]);
  });

  it("a snapshot's sync/async modes are stored and come back as they were", async () => {
    const c = testContainer();
    const { userId } = await newUser(c);
    const snapshot = { id: uuidv7(), at: 10, titles: ["Work", "A", "B"], ranks: [1, 2, 2], taskIds: [null, "a", "b"], folderIds: ["w", null, null], modes: [null, "async", "async"] as ("sync" | "async" | null)[], confirmed: true };
    await c.useCases.push.execute(userId, [ch({ op: "recordPriority", snapshot })]);
    expect((await c.useCases.pull.execute(userId, 0)).upserts.priorityHistory).toEqual([snapshot]);
  });
});
