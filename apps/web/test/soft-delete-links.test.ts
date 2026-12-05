/** SOFT DELETE and restore, and LOG → TASK links. */
import { describe, expect, it } from "vitest";
import { MemoryStore } from "../src/adapters/memory-store.ts";
import { FolderActions, LogActions, PriorityActions, TaskActions, TimerActions } from "../src/core/actions.ts";

const at = (h: number, m = 0) => new Date(2026, 10, 5, h, m).getTime();
const DAY = "2026-11-05";

function setup() {
  const store = new MemoryStore();
  const sync = { requestSync: () => undefined };
  return {
    store,
    tasks: new TaskActions({ store, sync }),
    folders: new FolderActions({ store, sync }),
    priority: new PriorityActions({ store, sync }),
    logs: new LogActions({ store, sync }),
    timer: new TimerActions({ store, sync }),
    all: async (title: string) => (await store.listAllTasks()).find((t) => t.title === title)!,
  };
}

describe("soft delete and restore", () => {
  it("a removed task is hidden everywhere but kept; Restore brings it back to the top of its folder (and its deleted folders)", async () => {
    const app = setup();
    const work = await app.folders.create("Work");
    const a = await app.tasks.create({ title: "A", folderId: work });
    await app.priority.addToList({ kind: "task", id: a.id });
    await app.folders.remove(work, 1000);
    expect(await app.store.listTasks()).toEqual([]);
    expect(await app.store.listFolders()).toEqual([]);
    expect(await app.store.listPlacements()).toEqual([]);
    expect((await app.all("A")).deletedAt).toBe(1000);

    await app.tasks.restore(a.id);
    expect((await app.store.listTasks()).map((t) => t.title)).toEqual(["A"]);
    expect((await app.store.listFolders()).map((f) => f.name)).toEqual(["Work"]);
    expect(await app.store.listPlacements()).toEqual([]); // not back on the list by itself
  });

  it("a REMINDER card is hard-deleted: no trace", async () => {
    const app = setup();
    await app.timer.restart(at(8));
    const r = await app.timer.logAndRestart("Gym;", at(9));
    if (!r.ok) throw new Error(r.error);
    await app.logs.skipReason(r.entries[0]!.id);
    const reminder = (await app.store.listTasks()).find((t) => t.reasonLogId)!;
    await app.tasks.remove(reminder.id);
    expect((await app.store.listAllTasks()).some((t) => t.id === reminder.id)).toBe(false);
  });
});

describe("log links", () => {
  it("a log links to its task by id with a frozen description; the same title in two folders links to both", async () => {
    const app = setup();
    const f1 = await app.folders.create("Home");
    const f2 = await app.folders.create("Work");
    const a = await app.tasks.create({ title: "Email", description: "inbox zero", folderId: f1 });
    const b = await app.tasks.create({ title: "Email", folderId: f2 });
    const r = await app.logs.add(DAY, 600, "Email", at(9));
    if (!r.ok) throw new Error(r.error);
    expect(new Set(r.entry.taskIds)).toEqual(new Set([a.id, b.id]));
    expect(r.entry.taskDescription).toBe("inbox zero"); // the first task's, frozen

    // Deleting the task never touches the log; the link still finds it.
    await app.tasks.remove(a.id);
    const kept = (await app.store.listLogsForDay(DAY))[0]!;
    expect(kept.taskIds).toContain(a.id);
    expect((await app.store.listAllTasks()).find((t) => t.id === a.id)?.deletedAt).not.toBeNull();
  });

  it("a log of a title only a DELETED task has links to it, and it stays deleted (no new task)", async () => {
    const app = setup();
    const a = await app.tasks.create({ title: "Gym" });
    await app.tasks.remove(a.id);
    const r = await app.logs.add(DAY, 600, "Gym", at(9));
    if (!r.ok) throw new Error(r.error);
    expect(r.entry.taskIds).toEqual([a.id]);
    expect(await app.store.listTasks()).toEqual([]);
    expect((await app.store.listAllTasks()).length).toBe(1);
  });
});

