/**
 * PHOTO QUEUE: photos of handwritten lists wait here, ON THIS DEVICE, until
 * the server's local model reads them. You can keep taking photos: each one
 * joins the queue, and reading starts in the background, oldest first, one
 * at a time.
 *
 *   take photo ─► waiting ─► reading ─► read (draft cards; photo dropped)
 *                   ▲            │
 *                   └────────────┘  offline / reader not running: try later
 *
 * Read cards wait for the review screen, which turns them into tasks.
 */
import { uuidv7, type PhotoCard } from "@pm/shared";
import { AuthExpiredError, NetworkError, RemoteError } from "./errors.ts";
import type { PhotoJob, PhotoJobStore, PhotoReaderApi } from "./ports.ts";

/** Why the queue is not reading right now (null: it is, or nothing waits). */
export type PhotoPause = null | "offline" | "reader" | "signedOut";

export interface PhotoQueueStatus {
  waiting: number;
  reading: number;
  /** Photos read: their cards wait for review. */
  read: number;
  failed: number;
  pause: PhotoPause;
  /** The server's words when the reader is unavailable. */
  message: string | null;
}

export interface PhotoQueueDeps {
  jobs: PhotoJobStore;
  api: PhotoReaderApi;
  /** False when the browser knows it is offline. */
  isOnline?: () => boolean;
  now?: () => number;
}

export class PhotoQueue {
  private readonly deps: PhotoQueueDeps;
  private current: Promise<void> | null = null;
  private again = false;
  private pause: PhotoPause = null;
  private message: string | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(deps: PhotoQueueDeps) {
    this.deps = deps;
  }

  /** Add one (already shrunk) photo, then start reading if possible. */
  async add(imageBase64: string): Promise<PhotoJob> {
    const now = (this.deps.now ?? Date.now)();
    const job: PhotoJob = { id: uuidv7(now), createdAt: now, status: "waiting", image: imageBase64 };
    await this.deps.jobs.putPhotoJob(job);
    void this.run();
    return job;
  }

  /**
   * A photo marked "reading" when the app was closed never finished: back
   * to waiting. Call once at start-up.
   */
  async recover(): Promise<void> {
    for (const j of await this.deps.jobs.listPhotoJobs()) {
      if (j.status === "reading") await this.deps.jobs.putPhotoJob({ ...j, status: "waiting" });
    }
    await this.run();
  }

  /** Read every waiting photo, one at a time. Safe to call any time (online again, timer...). */
  run(): Promise<void> {
    if (this.current) {
      this.again = true;
      return this.current; // resolves when the run in progress (and its re-run) ends
    }
    this.current = (async () => {
      try {
        do {
          this.again = false;
          await this.drain();
        } while (this.again && this.pause === null);
      } finally {
        this.current = null;
      }
    })();
    return this.current;
  }

  private async drain(): Promise<void> {
    for (;;) {
      const next = (await this.deps.jobs.listPhotoJobs()).find((j) => j.status === "waiting");
      if (!next) {
        this.setPause(null, null);
        return;
      }
      if (this.deps.isOnline && !this.deps.isOnline()) {
        this.setPause("offline", null);
        return;
      }
      await this.deps.jobs.putPhotoJob({ ...next, status: "reading" });
      try {
        const cards = await this.deps.api.readPhoto(next.image);
        // Read: the photo itself is dropped right away; only the cards stay.
        await this.deps.jobs.putPhotoJob({ ...next, status: "read", image: "", cards });
        this.setPause(null, null);
      } catch (err) {
        const back = { ...next, status: "waiting" as const };
        if (err instanceof NetworkError) {
          await this.deps.jobs.putPhotoJob(back);
          this.setPause("offline", null);
          return;
        }
        if (err instanceof AuthExpiredError) {
          await this.deps.jobs.putPhotoJob(back);
          this.setPause("signedOut", null);
          return;
        }
        if (err instanceof RemoteError && (err.code === "reader_unavailable" || err.code === "internal" || err.code === "rate_limited")) {
          await this.deps.jobs.putPhotoJob(back);
          this.setPause("reader", err.message);
          return;
        }
        // The server refused this photo itself (too big, not an image): it will never work.
        const why = err instanceof Error ? err.message : "Could not read this photo";
        await this.deps.jobs.putPhotoJob({ ...next, status: "failed", image: "", error: why });
      }
    }
  }

  /** Drop jobs: after their cards were added (or discarded), or a failed photo. */
  async remove(ids: readonly string[]): Promise<void> {
    await this.deps.jobs.deletePhotoJobs(ids);
  }

  /** Every read card, in photo order then paper order, with the photo it came from. */
  async readCards(): Promise<{ jobId: string; card: PhotoCard }[]> {
    return (await this.deps.jobs.listPhotoJobs())
      .filter((j) => j.status === "read")
      .flatMap((j) => (j.cards ?? []).map((card) => ({ jobId: j.id, card })));
  }

  async status(): Promise<PhotoQueueStatus> {
    const jobs = await this.deps.jobs.listPhotoJobs();
    const count = (s: PhotoJob["status"]) => jobs.filter((j) => j.status === s).length;
    const waiting = count("waiting");
    // The browser may know it is offline before any request fails.
    const pause = waiting > 0 && this.pause === null && this.deps.isOnline && !this.deps.isOnline() ? "offline" : this.pause;
    return { waiting, reading: count("reading"), read: count("read"), failed: count("failed"), pause: waiting > 0 ? pause : null, message: this.message };
  }

  /** Photos that could not be read (shown so the user can dismiss them). */
  async failedJobs(): Promise<PhotoJob[]> {
    return (await this.deps.jobs.listPhotoJobs()).filter((j) => j.status === "failed");
  }

  /** Called when a job or the pause changes. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    const off = this.deps.jobs.subscribe(listener);
    return () => {
      this.listeners.delete(listener);
      off();
    };
  }

  private setPause(pause: PhotoPause, message: string | null) {
    if (pause === this.pause && message === this.message) return;
    this.pause = pause;
    this.message = message;
    for (const l of this.listeners) l();
  }
}
