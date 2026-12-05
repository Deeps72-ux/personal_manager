/**
 * Logging an activity that is no task yet ("journey/metro_travel"), and the
 * SYNC / ASYNC mode frozen on each log.
 */
import { describe, expect, it } from "vitest";
import { MemoryStore } from "../src/adapters/memory-store.ts";
import { FolderActions, LogActions, PriorityActions, TaskActions, TimerActions } from "../src/core/actions.ts";
import { buildFolderTree } from "../src/core/folders.ts";
import { splitPriority } from "../src/core/views.ts";

const at = (h: number, m = 0) => new Date(2026, 10, 5, h, m).getTime();
const DAY = "2026-11-05";

function setup() {
  const store = new MemoryStore();
  const sync = { requestSync: () => undefined };
  const raw = new TaskActions({ store, sync });
  const priority = new PriorityActions({ store, sync });
  return {
    store,
    raw,
    priority,
    folders: new FolderActions({ store, sync }),
    logs: new LogActions({ store, sync }),
    timer: new TimerActions({ store, sync }),
    shown: async () =>
      splitPriority(await store.listTasks(), await store.listPlacements(), await store.listFolders())
        .ranked.map((c) => `${c.title}${c.rank}`)
        .join(" "),
    task: async (title: string) => (await store.listTasks()).find((t) => t.title === title),
    path: async (title: string) => {
      const tree = buildFolderTree(await store.listFolders(), await store.listTasks());
      const t = (await store.listTasks()).find((x) => x.title === title)!;
      const names: string[] = [];
      for (let id = tree.folderOf(t); id !== null; id = tree.parentOf(id)) names.unshift(tree.get(id)!.name);
      return names.join("/");
    },
  };
}

describe("logging an activity that is no task yet", () => {
  it("'journey/metro_travel' makes the folder and the task, on top of the list (not confirmed); the log is the task's title", async () => {
    const app = setup();
    const gym = await app.raw.create({ title: "Gym" });
    await app.priority.addToList({ kind: "task", id: gym.id });
    await app.priority.confirm(at(7));
    await app.timer.restart(at(8));
    const r = await app.timer.logAndRestart("journey/metro_travel;", at(9));
    if (!r.ok) throw new Error(r.error);
    expect(r.entries.map((e) => e.taskTitle)).toEqual(["metro_travel"]);
    expect(await app.path("metro_travel")).toBe("journey");
    expect(await app.shown()).toBe("metro_travel1 Gym2");
    expect((await app.store.listHistory()).at(-1)!.titles).toEqual(["Gym"]); // not confirmed

    // Again: the folder and the task are found (names ignoring case), nothing new is made.
    const again = await app.logs.add(DAY, 600, "Journey/Metro_Travel", at(6)); // before the timer's time
    if (!again.ok) throw new Error(again.error);
    expect(again.entry.taskTitle).toBe("metro_travel");
    expect((await app.store.listFolders()).map((f) => f.name)).toEqual(["journey"]);
    expect((await app.store.listTasks()).filter((t) => t.title === "metro_travel")).toHaveLength(1);
  });

  it("folders nest to any depth, existing ones are reused; a plain unknown activity becomes a top-level task", async () => {
    const app = setup();
    const travel = await app.folders.create("Travel");
    await app.timer.restart(at(8));
    await app.timer.logSegments(
      [
        { start: at(8), end: at(8, 30), text: "travel/city/bus;", locked: null },
        { start: at(8, 30), end: at(9), text: "Lunch;", locked: null },
      ],
      at(9),
    );
    expect(await app.path("bus")).toBe("Travel/city");
    expect((await app.store.listFolders()).filter((f) => f.parentId === null).map((f) => f.id)).toEqual([travel]);
    expect(await app.path("Lunch")).toBe("");
    expect(await app.shown()).toBe("Lunch1 bus2");
    // An existing task, typed exactly, is that task: nothing is made.
    const before = (await app.store.listTasks()).length;
    await app.logs.add(DAY, 600, "lunch", at(6));
    expect((await app.store.listTasks()).length).toBe(before);
  });
});

describe("the SYNC / ASYNC mode is frozen on each log", () => {
  it("a log keeps the mode its task had when it was logged", async () => {
    const app = setup();
    const mail = await app.raw.create({ title: "Mail" });
    const first = await app.logs.add(DAY, 600, "Mail", at(9));
    await app.priority.setMode(mail.id, "async");
    const second = await app.logs.add(DAY, 600, "Mail", at(10));
    await app.priority.setMode(mail.id, "sync");
    if (!first.ok || !second.ok) throw new Error("not logged");
    const logs = await app.store.listLogsForDay(DAY);
    expect(logs.find((l) => l.id === first.entry.id)!.mode ?? "sync").toBe("sync");
    expect(logs.find((l) => l.id === second.entry.id)!.mode).toBe("async");
  });

  it("touching logs of one activity merge only when their modes match", async () => {
    const app = setup();
    const mail = await app.raw.create({ title: "Mail" });
    await app.logs.add(DAY, 600, "Mail", at(9)); // sync 09:00–09:10
    await app.priority.setMode(mail.id, "async");
    await app.logs.add(DAY, 600, "Mail", at(9, 10)); // async 09:10–09:20: kept apart
    await app.logs.add(DAY, 600, "Mail", at(9, 20)); // async 09:20–09:30: merges with the one before
    const logs = (await app.store.listLogsForDay(DAY)).sort((a, b) => a.startMs! - b.startMs!);
    expect(logs.map((l) => [l.seconds, l.mode ?? "sync"])).toEqual([
      [600, "sync"],
      [1200, "async"],
    ]);
  });
});
