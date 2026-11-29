/**
 * PRIORITY list items and ranks: task cards and FOLDER blocks added from the
 * TASKS tab, ranks typed on them (ties allowed), erased by drags, adding,
 * removing and the queue; scored by step among the ranks in use, a task
 * inside a folder block taking the block's rank.
 */
import { describe, expect, it } from "vitest";
import { rankDeviation, topTitles, type Folder, type Placement, type Task } from "@pm/shared";
import { MemoryStore } from "../src/adapters/memory-store.ts";
import { FolderActions, PriorityActions, TaskActions } from "../src/core/actions.ts";
import { activityFolders } from "../src/core/folders.ts";
import { pickOrder, rankedList, splitPriority } from "../src/core/views.ts";

const task = (id: string, folderId: string | null = null): Task => ({
  id,
  title: id,
  description: null,
  dueDate: null,
  folderId,
  folderRank: "a0",
});
const place = (taskId: string, rank: string, userRank?: number): Placement => ({ taskId, rank, ...(userRank ? { userRank } : {}) });
const folder = (id: string, parentId: string | null, listRank?: string): Folder => ({
  id,
  name: id,
  parentId,
  rank: "a0",
  ...(listRank ? { listRank } : {}),
});
const shown = (cards: ReturnType<typeof rankedList>) => cards.map((c) => `${c.id}${c.rank}`).join(" ");

describe("rankedList", () => {
  it("ranks by position until a rank is typed; a typed card moves, the others keep their numbers", () => {
    const tasks = ["A", "B", "C", "D"].map((id) => task(id));
    const plain = ["A", "B", "C", "D"].map((id, i) => place(id, `a${i}`));
    expect(shown(rankedList(tasks, plain, []))).toBe("A1 B2 C3 D4");
    const typed = plain.map((p) => (p.taskId === "D" ? { ...p, userRank: 1 } : p));
    expect(shown(rankedList(tasks, typed, []))).toBe("A1 D1 B2 C3");
  });

  it("a folder on the list is one block; what is inside it (at any depth) never shows separately", () => {
    const tasks = [task("X"), task("W1", "work"), task("W2", "deep"), task("H", "home")];
    const placements = ["X", "W1", "W2", "H"].map((id, i) => place(id, `a${i + 1}`));
    const folders = [folder("work", null, "a0"), folder("deep", "work", "a5"), folder("home", null)];
    expect(shown(rankedList(tasks, placements, folders))).toBe("work1 X2 H3");
    expect(rankedList(tasks, placements, folders)[0]).toMatchObject({ kind: "folder", title: "work", task: null });
    // Picks: the block gives every task inside it, then the rest.
    expect(pickOrder(tasks, placements, folders).map((t) => t.id)).toEqual(["W2", "W1", "X", "H"]); // the TASKS tab order: sub-folders first
  });
});

describe("scoring with ranks", () => {
  it("ties score the same; gaps don't count (step among the ranks in use)", () => {
    const titles = ["A", "B", "C", "D"];
    const ranks = [1, 1, 1, 4];
    expect(rankDeviation("B", titles, ranks)).toBe(0);
    expect(rankDeviation("D", titles, ranks)).toBeCloseTo(100 / 3);
    expect(rankDeviation("Other", titles, ranks)).toBeCloseTo(200 / 3);
    // Older snapshots (no ranks): positions, as before.
    expect(rankDeviation("D", titles)).toBe(60);
    expect(topTitles(titles, ranks)).toBe("A, B, C");
    expect(topTitles(titles)).toBe("A");
  });

  it("a task inside a folder block (as the TASKS tab is now, nested too) scores as the block's rank", () => {
    const tasks = [task("Gym"), task("Mail", "deep")];
    const folders = [folder("work", null), folder("deep", "work")];
    const foldersOf = activityFolders(folders, tasks);
    const titles = ["Gym", "Work"];
    const folderIds = [null, "work"];
    expect(rankDeviation("Mail", titles, [1, 2], folderIds, foldersOf)).toBeCloseTo(100 / 3);
    expect(rankDeviation("Gym", titles, [1, 2], folderIds, foldersOf)).toBe(0);
    expect(rankDeviation("Other", titles, [1, 2], folderIds, foldersOf)).toBeCloseTo(200 / 3);
    // Without knowing the folders (older callers), only titles match.
    expect(rankDeviation("Mail", titles, [1, 2], folderIds)).toBeCloseTo(200 / 3);
  });
});

function setup() {
  const store = new MemoryStore();
  const sync = { requestSync: () => undefined };
  const raw = new TaskActions({ store, sync });
  const priority = new PriorityActions({ store, sync });
  const app = {
    store,
    raw,
    folders: new FolderActions({ store, sync }),
    priority,
    /** Make a task and "Add to list now". */
    add: async (title: string, folderId: string | null = null) => {
      const t = await raw.create({ title, folderId });
      await priority.addToList({ kind: "task", id: t.id });
      return t;
    },
    shown: async () =>
      splitPriority(await store.listTasks(), await store.listPlacements(), await store.listFolders())
        .ranked.map((c) => `${c.title}${c.rank}`)
        .join(" "),
    id: async (title: string) => (await store.listTasks()).find((t) => t.title === title)!.id,
    ops: async () => (await store.listOutbox()).map((c) => c.op),
  };
  return app;
}

describe("rank actions", () => {
  it("typing a rank: 1 up to the number of items; clear goes back to the position", async () => {
    const app = setup();
    for (const t of ["D", "C", "B", "A"]) await app.add(t);
    await app.priority.setRank(await app.id("D"), 1);
    await app.priority.setRank(await app.id("C"), 1);
    expect(await app.shown()).toBe("A1 C1 D1 B2");
    await expect(app.priority.setRank(await app.id("A"), 5)).rejects.toThrow("from 1 to 4");
    await expect(app.priority.setRank(await app.id("A"), 0)).rejects.toThrow("from 1 to 4");
    await app.priority.setRank(await app.id("C"), null);
    expect(await app.shown()).toBe("A1 D1 B2 C3");
  });

  it("a drag, the queue, a returning task, adding and removing each erase typed ranks; positions become what was shown", async () => {
    const app = setup();
    for (const t of ["D", "C", "B", "A"]) await app.add(t);
    await app.priority.setRank(await app.id("D"), 1); // A1 D1 B2 C3
    await app.priority.move(await app.id("C"), 0);
    expect(await app.shown()).toBe("C1 A2 D3 B4");
    expect(await app.ops()).toContain("clearTaskRanks");

    await app.priority.setRank(await app.id("B"), 1); // C1 B1 A2 D3
    await app.priority.enqueue(await app.id("A"));
    expect(await app.shown()).toBe("C1 B2 D3");
    await app.priority.setRank(await app.id("D"), 1);
    await app.priority.dequeue(await app.id("A"));
    expect(await app.shown()).toBe("A1 C2 D3 B4");
    await app.priority.setRank(await app.id("B"), 1);
    await app.add("E");
    expect(await app.shown()).toBe("E1 A2 B3 C4 D5");
    await app.priority.setRank(await app.id("D"), 1);
    await app.priority.remove({ kind: "task", id: await app.id("A") });
    expect(await app.shown()).toBe("E1 D2 B3 C4");
    // Removed from the list, it is still a task.
    expect((await app.store.listTasks()).some((t) => t.title === "A")).toBe(true);
  });

  it("a new task is not on the list; Add to list now puts it on top, once", async () => {
    const app = setup();
    await app.add("A");
    const b = await app.raw.create({ title: "B" });
    expect(await app.shown()).toBe("A1");
    expect(await app.priority.addToList({ kind: "task", id: b.id })).toEqual({ ok: true });
    expect(await app.shown()).toBe("B1 A2");
    expect(await app.priority.addToList({ kind: "task", id: b.id })).toEqual({ ok: false, error: "Already on the list" });
    // A queued task comes back out of the queue.
    await app.priority.enqueue(b.id);
    expect(await app.priority.addToList({ kind: "task", id: b.id })).toEqual({ ok: true });
    expect(await app.shown()).toBe("B1 A2");
  });

  it("adding a folder: one block on top that takes in what was on the list from inside it; inner items are refused", async () => {
    const app = setup();
    const work = await app.folders.create("Work");
    const deep = await app.folders.create("Deep", work);
    await app.add("X");
    await app.add("W1", work);
    await app.add("W2", deep);
    const queued = await app.add("W3", work);
    await app.priority.enqueue(queued.id);
    expect(await app.shown()).toBe("W21 W12 X3");
    expect(await app.priority.addToList({ kind: "folder", id: deep })).toEqual({ ok: true });
    expect(await app.shown()).toBe("Deep1 W12 X3");

    expect(await app.priority.addToList({ kind: "folder", id: work })).toEqual({ ok: true });
    expect(await app.shown()).toBe("Work1 X2");
    const folders = await app.store.listFolders();
    expect(folders.find((f) => f.id === deep)!.listRank ?? null).toBeNull();
    // Taken in: off the list, not queued; a queued task keeps waiting.
    expect((await app.store.listPlacements()).map((p) => p.taskId).sort()).toEqual([await app.id("X"), queued.id].sort());

    expect(await app.priority.addToList({ kind: "folder", id: work })).toEqual({ ok: false, error: "Already on the list" });
    expect(await app.priority.addToList({ kind: "folder", id: deep })).toEqual({ ok: false, error: 'Already on the list: inside "Work"' });
    expect(await app.priority.addToList({ kind: "task", id: await app.id("W2") })).toEqual({
      ok: false,
      error: 'Already on the list: inside "Work"',
    });

    // Typed rank, drag, remove: like any card.
    await app.priority.setRank(work, 2);
    expect(await app.shown()).toBe("Work2 X2");
    await app.priority.move(work, 1);
    expect(await app.shown()).toBe("X1 Work2");
    await app.priority.remove({ kind: "folder", id: work });
    expect(await app.shown()).toBe("X1");
    // Now its tasks can go on the list one by one.
    expect(await app.priority.addToList({ kind: "task", id: await app.id("W2") })).toEqual({ ok: true });
  });

  it("empty: the list shown is cleared; the queue keeps waiting; ✓ still needed", async () => {
    const app = setup();
    const work = await app.folders.create("Work");
    for (const t of ["C", "B", "A"]) await app.add(t);
    await app.priority.addToList({ kind: "folder", id: work });
    await app.priority.enqueue(await app.id("C"));
    await app.priority.confirm(1000);
    await app.priority.empty();
    expect(await app.shown()).toBe("");
    expect(splitPriority(await app.store.listTasks(), await app.store.listPlacements(), await app.store.listFolders()).queue).toHaveLength(1);
    expect(await app.store.listHistory()).toHaveLength(1);
    expect(await app.priority.confirm(2000)).toBe(false); // an empty list can't be confirmed
  });

  it("confirm snapshots ranks and what each item is; a rank edit makes it confirmable again", async () => {
    const app = setup();
    const work = await app.folders.create("Work");
    for (const t of ["C", "B", "A"]) await app.add(t);
    await app.priority.addToList({ kind: "folder", id: work });
    expect(await app.priority.confirm(1000)).toBe(true);
    expect(await app.priority.confirm(2000)).toBe(false);
    await app.priority.setRank(await app.id("C"), 1);
    expect(await app.priority.confirm(3000)).toBe(true);
    const last = (await app.store.listHistory()).at(-1)!;
    expect(last.titles).toEqual(["Work", "C", "A", "B"]);
    expect(last.ranks).toEqual([1, 1, 2, 3]);
    expect(last.folderIds).toEqual([work, null, null, null]);
    expect(last.taskIds).toEqual([null, await app.id("C"), await app.id("A"), await app.id("B")]);
  });
});
