/** A task's DIARY notes through the real SQLite adapter. */
import { describe, expect, it } from "vitest";
import { uuidv7 } from "@pm/shared";
import { ch, newUser, task, testContainer } from "./helpers.ts";

describe("task notes", () => {
  it("entries are added, replaced by id, kept oldest first, and deleted", async () => {
    const c = testContainer();
    const { userId } = await newUser(c);
    const a = task("A");
    const n1 = { id: uuidv7(), atMs: 2000, text: "second" };
    const n2 = { id: uuidv7(), atMs: 1000, text: "first" };
    await c.useCases.push.execute(userId, [
      ch({ op: "createTask", task: a }),
      ch({ op: "saveTaskNote", taskId: a.id, note: n1 }),
      ch({ op: "saveTaskNote", taskId: a.id, note: n2 }),
      ch({ op: "saveTaskNote", taskId: a.id, note: { ...n1, text: "second, edited", editedMs: 3000 } }),
    ]);
    expect((await c.useCases.pull.execute(userId, 0)).upserts.tasks[0]!.notes).toEqual([n2, { ...n1, text: "second, edited", editedMs: 3000 }]);
    await c.useCases.push.execute(userId, [ch({ op: "deleteTaskNote", taskId: a.id, noteId: n2.id })]);
    await c.useCases.push.execute(userId, [ch({ op: "deleteTaskNote", taskId: a.id, noteId: n1.id })]);
    expect((await c.useCases.pull.execute(userId, 0)).upserts.tasks[0]!.notes).toBeUndefined();
  });
});

