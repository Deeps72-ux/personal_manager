/**
 * PRIORITY list items and ranks: task cards added from the TASKS tab, one
 * rank per ROW (async cards can share a row; sync cards never do); folder
 * blocks and typed ranks from older versions still read; scored by step
 * among the ranks in use, a task inside a folder block taking its rank.
 */
import { describe, expect, it } from "vitest";
import { rankDeviation, topTitles, type Folder, type Placement, type Task } from "@pm/shared";
import { MemoryStore } from "../src/adapters/memory-store.ts";
import { FolderActions, PriorityActions, TaskActions } from "../src/core/actions.ts";
import { activityFolders } from "../src/core/folders.ts";
import { pickOrder, rankedList, rowDrop, rowsOf, splitPriority } from "../src/core/views.ts";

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
  /** A task made async (as with its SYNC / ASYNC button). */
  const makeAsync = async (app: ReturnType<typeof setup>, title: string) => app.priority.setMode(await app.id(title), "async");

  it("ranks are rows: async cards can share one (joinRow); sync cards always have their own", async () => {
    const app = setup();
    for (const t of ["D", "C", "B", "A"]) await app.add(t);
    expect(await app.shown()).toBe("A1 B2 C3 D4");
    await expect(app.priority.joinRow(await app.id("D"), await app.id("A"))).rejects.toThrow("Only async tasks");
    await makeAsync(app, "A");
    await makeAsync(app, "C");
    await makeAsync(app, "D");
    await app.priority.joinRow(await app.id("C"), await app.id("A"));
    expect(await app.shown()).toBe("A1 C1 B2 D3");
    await app.priority.joinRow(await app.id("D"), await app.id("C"));
    expect(await app.shown()).toBe("A1 C1 D1 B2");
    // A sync task can't join, and a row with a sync task can't be joined.
    await expect(app.priority.joinRow(await app.id("B"), await app.id("A"))).rejects.toThrow("Only async tasks");
    await expect(app.priority.joinRow(await app.id("A"), await app.id("B"))).rejects.toThrow("only async tasks can share");
    // Made sync, a card leaves its row: a row of its own right below it.
    await app.priority.setMode(await app.id("C"), "sync");
    expect(await app.shown()).toBe("A1 D1 C2 B3");
    // Dragged between rows: a row of its own there.
    await app.priority.move(await app.id("D"), 3);
    expect(await app.shown()).toBe("A1 C2 B3 D4");
    expect(await app.ops()).not.toContain("setTaskRank");
  });

  it("typed ranks from an older version still show; the next change to the list erases them", async () => {
    const app = setup();
    for (const t of ["D", "C", "B", "A"]) await app.add(t);
    await app.store.write(async (tx) => {
      const p = (await tx.getPlacement(await app.id("D")))!;
      await tx.putPlacement({ ...p, userRank: 1 });
    });
    expect(await app.shown()).toBe("A1 D1 B2 C3");
    await app.priority.move(await app.id("C"), 0);
    expect(await app.ops()).toContain("clearTaskRanks");
    // What was shown stays in order; the sync tie is split (sync tasks never share a rank).
    expect(await app.shown()).toBe("C1 A2 D3 B4");
  });

  it("the queue: a queued task turns async and waits; out of the queue it is the top row, alone, still async", async () => {
    const app = setup();
    for (const t of ["C", "B", "A"]) await app.add(t);
    await makeAsync(app, "B");
    await makeAsync(app, "C");
    await app.priority.joinRow(await app.id("C"), await app.id("B"));
    expect(await app.shown()).toBe("A1 B2 C2");
    await app.priority.enqueue(await app.id("A"));
    expect(await app.shown()).toBe("B1 C1");
    const a = (await app.store.listTasks()).find((t) => t.title === "A")!;
    expect(a.mode).toBe("async");
    await expect(app.priority.setMode(a.id, "sync")).rejects.toThrow("waiting queue");
    await app.priority.enqueue(await app.id("B"));
    await app.priority.dequeue(a.id);
    expect(await app.shown()).toBe("A1 C2");
    await app.priority.dequeue(await app.id("B"));
    expect(await app.shown()).toBe("B1 A2 C3"); // the top row, alone (never back into its old row)
    expect((await app.store.listTasks()).find((t) => t.title === "B")!.mode).toBe("async");
    await app.priority.setMode(a.id, "sync"); // out of the queue: unlocked
    await app.add("E");
    expect(await app.shown()).toBe("E1 B2 A3 C4");
    await app.priority.remove({ kind: "task", id: a.id });
    expect(await app.shown()).toBe("E1 B2 C3");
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

  it("adding a folder: one row of its async tasks on top, then each sync task in its own row; queued tasks keep waiting", async () => {
    const app = setup();
    const work = await app.folders.create("Work");
    const deep = await app.folders.create("Deep", work);
    await app.add("X");
    const s1 = await app.raw.create({ title: "S1", folderId: work });
    const a1 = await app.raw.create({ title: "A1", folderId: work });
    const a2 = await app.raw.create({ title: "A2", folderId: deep });
    const s2 = await app.add("S2", deep); // on the list already: it moves up with the folder
    const queued = await app.add("Q", work);
    await app.priority.enqueue(queued.id);
    await app.priority.setMode(a1.id, "async");
    await app.priority.setMode(a2.id, "async");
    expect(await app.shown()).toBe("S21 X2");

    expect(await app.priority.addToList({ kind: "folder", id: work })).toEqual({ ok: true });
    // TASKS tab order: newest first in a folder (A1, S1), then the sub-folder Deep (S2, A2).
    expect(await app.shown()).toBe("A11 A21 S12 S23 X4");
    // The folder is not a block: its rows are ordinary rows.
    expect((await app.store.listFolders()).every((f) => !f.listRank)).toBe(true);
    expect((await app.store.listPlacements()).find((p) => p.taskId === queued.id)!.queuedAt).not.toBeNull();
    // Tasks added to the folder later don't come.
    await app.raw.create({ title: "Later", folderId: work });
    expect(await app.shown()).toBe("A11 A21 S12 S23 X4");
    // Its rows are ordinary rows: each card moves on its own.
    await app.priority.move(s1.id, 4);
    expect(await app.shown()).toBe("A11 A21 S22 X3 S14");
    void s2;
    // A folder with no tasks (or only queued ones) adds nothing, with a reason.
    const empty = await app.folders.create("Empty");
    expect(await app.priority.addToList({ kind: "folder", id: empty })).toEqual({ ok: false, error: '"Empty" has no tasks' });
  });

  it("a folder block from an older version still shows as one rank; adding the folder again replaces it with its tasks", async () => {
    const app = setup();
    const work = await app.folders.create("Work");
    await app.raw.create({ title: "W1", folderId: work });
    await app.add("X");
    await app.store.write(async (tx) => {
      const f = (await tx.getFolder(work))!;
      await tx.putFolder({ ...f, listRank: "z0" });
    });
    expect(await app.shown()).toBe("X1 Work2");
    expect(await app.priority.addToList({ kind: "task", id: await app.id("W1") })).toEqual({ ok: false, error: 'Already on the list: inside "Work"' });
    expect(await app.priority.addToList({ kind: "folder", id: work })).toEqual({ ok: true });
    expect(await app.shown()).toBe("W11 X2");
  });

  it("empty: the list shown is cleared; the queue keeps waiting; ✓ still needed", async () => {
    const app = setup();
    for (const t of ["C", "B", "A"]) await app.add(t);
    await app.priority.enqueue(await app.id("C"));
    await app.priority.confirm(1000);
    await app.priority.empty();
    expect(await app.shown()).toBe("");
    expect(splitPriority(await app.store.listTasks(), await app.store.listPlacements(), await app.store.listFolders()).queue).toHaveLength(1);
    expect(await app.store.listHistory()).toHaveLength(1);
    expect(await app.priority.confirm(2000)).toBe(false); // an empty list can't be confirmed
  });

  it("confirm snapshots each row's rank (async cards in a row tie); joining a row makes it confirmable again", async () => {
    const app = setup();
    for (const t of ["C", "B", "A"]) await app.add(t);
    expect(await app.priority.confirm(1000)).toBe(true);
    expect(await app.priority.confirm(2000)).toBe(false);
    await makeAsync(app, "A");
    await makeAsync(app, "C");
    await app.priority.joinRow(await app.id("C"), await app.id("A"));
    expect(await app.priority.confirm(3000)).toBe(true);
    const last = (await app.store.listHistory()).at(-1)!;
    expect(last.titles).toEqual(["A", "C", "B"]);
    expect(last.ranks).toEqual([1, 1, 2]);
    expect(last.taskIds).toEqual([await app.id("A"), await app.id("C"), await app.id("B")]);
  });
});

describe("rowDrop: where a dragged card lands on a row", () => {
  const tasks = [task("A"), task("B"), { ...task("C"), mode: "async" as const }, { ...task("D"), mode: "async" as const }, { ...task("E"), mode: "async" as const }];
  const placements = [place("A", "a0"), { ...place("C", "a1"), rowId: "0190e1c4-0000-7000-8000-000000000001" }, { ...place("D", "a2"), rowId: "0190e1c4-0000-7000-8000-000000000001" }, place("B", "a3"), place("E", "a4")];
  const cards = rankedList(tasks, placements, []);
  const rows = rowsOf(cards);
  const card = (id: string) => cards.find((c) => c.id === id)!;
  it("rows: A | C D (async, one rank) | B | E", () => {
    expect(rows.map((r) => r.map((c) => `${c.id}${c.rank}`).join(" "))).toEqual(["A1", "C2 D2", "B3", "E4"]);
  });
  it("an async card joins a row of async cards in its middle; above or below its edges", () => {
    expect(rowDrop(rows, card("E"), 1, 0.5)).toEqual({ row: 1, zone: "join" });
    expect(rowDrop(rows, card("E"), 1, 0.1)).toEqual({ row: 1, zone: "before" });
    expect(rowDrop(rows, card("E"), 1, 0.9)).toEqual({ row: 1, zone: "after" });
  });
  it("a sync card never joins; nothing joins a sync row; a card alone over its own row goes nowhere", () => {
    expect(rowDrop(rows, card("B"), 1, 0.5)).toEqual({ row: 1, zone: "after" });
    expect(rowDrop(rows, card("E"), 0, 0.4)).toEqual({ row: 0, zone: "before" });
    expect(rowDrop(rows, card("E"), 3, 0.5)).toBeNull();
  });
});
