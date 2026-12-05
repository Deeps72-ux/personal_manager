/** A task's DIARY notes. */
import { describe, expect, it } from "vitest";
import { MemoryStore } from "../src/adapters/memory-store.ts";
import { TaskActions } from "../src/core/actions.ts";

function setup() {
  const store = new MemoryStore();
  const tasks = new TaskActions({ store, sync: { requestSync: () => undefined } });
  return { store, tasks, all: async (title: string) => (await store.listAllTasks()).find((t) => t.title === title)! };
}

describe("diary notes", () => {
  it("entries are added with their time, edited (marked), deleted; empty text is refused", async () => {
    const app = setup();
    const a = await app.tasks.create({ title: "A" });
    const n = await app.tasks.addNote(a.id, "started", 1000);
    await app.tasks.addNote(a.id, "halfway", 2000);
    await app.tasks.editNote(a.id, n.id, "started late", 3000);
    expect((await app.all("A")).notes).toEqual([
      { id: n.id, atMs: 1000, text: "started late", editedMs: 3000 },
      expect.objectContaining({ atMs: 2000, text: "halfway" }),
    ]);
    await expect(app.tasks.addNote(a.id, "   ")).rejects.toThrow("Type something first");
    await app.tasks.deleteNote(a.id, n.id);
    expect((await app.all("A")).notes?.map((x) => x.text)).toEqual(["halfway"]);
  });
});

