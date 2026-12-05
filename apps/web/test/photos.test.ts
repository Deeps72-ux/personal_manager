/** PHOTO cards becoming tasks, and the PHOTO QUEUE (offline, reader down, read). */
import { describe, expect, it } from "vitest";
import type { PhotoCard } from "@pm/shared";
import { MemoryPhotoJobs, MemoryStore } from "../src/adapters/memory-store.ts";
import { FolderActions, PhotoActions, TaskActions } from "../src/core/actions.ts";
import { NetworkError, RemoteError } from "../src/core/errors.ts";
import { PhotoQueue } from "../src/core/photo-queue.ts";
import { splitPriority } from "../src/core/views.ts";

function setup() {
  const store = new MemoryStore();
  const sync = { requestSync: () => undefined };
  return {
    store,
    tasks: new TaskActions({ store, sync }),
    folders: new FolderActions({ store, sync }),
    photos: new PhotoActions({ store, sync }),
    shown: async () =>
      splitPriority(await store.listTasks(), await store.listPlacements(), await store.listFolders())
        .ranked.map((c) => c.title)
        .join(" "),
  };
}

describe("photo cards → tasks", () => {
  const card = (title: string, extra: Partial<PhotoCard> = {}): PhotoCard => ({ title, description: null, mode: "sync", ...extra });

  it("keeps the paper's order on top of the list (each its own row), drops exact repeats silently, restores an exact deleted one", async () => {
    const app = setup();
    const home = await app.folders.create("Home");
    await app.tasks.create({ title: "Milk", folderId: home });
    const gone = await app.tasks.create({ title: "Bills" });
    await app.tasks.setDescription(gone.id, "electricity");
    await app.tasks.remove(gone.id);

    const r = await app.photos.importCards([
      { ...card("Laundry", { mode: "async" }), folderId: home },
      { ...card("Milk"), folderId: home }, // already there: dropped
      { ...card("Milk"), folderId: null }, // another folder: new
      { ...card("Bills", { description: "electricity" }), folderId: null }, // the deleted one comes back
      { ...card("Laundry", { mode: "async" }), folderId: home }, // repeat in this batch: dropped
    ]);
    expect(r).toEqual({ ok: true, created: 2, restored: 1, skipped: 2 });
    expect(await app.shown()).toBe("Laundry Milk Bills");
    expect((await app.store.listTasks()).find((t) => t.title === "Laundry")?.mode).toBe("async");
    expect((await app.store.listTasks()).find((t) => t.id === gone.id)).toBeTruthy();
    expect(await app.photos.importCards([{ ...card("a;b"), folderId: null }])).toEqual({ ok: false, error: "A title cannot contain ';'" });
  });
});

describe("photo queue", () => {
  it("reads photos one at a time; offline or reader down = they wait; once read the photo is dropped", async () => {
    const jobs = new MemoryPhotoJobs();
    let mode: "offline" | "down" | "ok" = "offline";
    const seen: string[] = [];
    const queue = new PhotoQueue({
      jobs,
      now: (() => {
        let t = 1;
        return () => t++;
      })(),
      api: {
        readPhoto: async (img) => {
          if (mode === "offline") throw new NetworkError();
          if (mode === "down") throw new RemoteError("reader_unavailable", "Ollama is not running", 503);
          seen.push(img);
          return [{ title: `from ${img}`, description: null, mode: "sync" }];
        },
      },
    });
    await queue.add("p1");
    await queue.add("p2");
    await queue.run();
    expect(await queue.status()).toMatchObject({ waiting: 2, pause: "offline" });

    mode = "down";
    await queue.run();
    expect(await queue.status()).toMatchObject({ waiting: 2, pause: "reader", message: "Ollama is not running" });

    mode = "ok";
    await queue.run();
    expect(seen).toEqual(["p1", "p2"]); // oldest first
    expect(await queue.status()).toMatchObject({ waiting: 0, read: 2, pause: null });
    expect((await jobs.listPhotoJobs()).every((j) => j.image === "")).toBe(true);
    const cards = await queue.readCards();
    expect(cards.map((c) => c.card.title)).toEqual(["from p1", "from p2"]);
    await queue.remove([...new Set(cards.map((c) => c.jobId))]);
    expect(await jobs.listPhotoJobs()).toEqual([]);
  });

  it("a photo the server refuses fails (photo dropped); one left 'reading' by a closed app goes back to waiting", async () => {
    const jobs = new MemoryPhotoJobs();
    await jobs.putPhotoJob({ id: "x", createdAt: 1, status: "reading", image: "p" });
    const queue = new PhotoQueue({
      jobs,
      api: {
        readPhoto: async () => {
          throw new RemoteError("invalid_request", "image must be base64", 400);
        },
      },
    });
    await queue.recover();
    await queue.run();
    expect(await queue.failedJobs()).toEqual([{ id: "x", createdAt: 1, status: "failed", image: "", error: "image must be base64" }]);
  });
});
