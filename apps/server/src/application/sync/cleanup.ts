import type { Repositories } from "../../ports/repositories.ts";
import type { UnitOfWork } from "../../ports/unit-of-work.ts";
import type { Clock } from "../../ports/services.ts";
import { DAY_MS } from "../auth/sessions.ts";

/** How often each user's ORPHANED deleted tasks are cleaned up: once a month. */
export const ORPHAN_CLEANUP_EVERY_MS = 30 * DAY_MS;

/**
 * Housekeeping: drop change_log rows past retention and expired sessions,
 * and once a month per user, hard-delete ORPHANS (see `cleanOrphans`).
 */
export class Cleanup {
  private readonly deps: { uow: UnitOfWork; clock: Clock; changeLogRetentionDays: number };

  constructor(deps: { uow: UnitOfWork; clock: Clock; changeLogRetentionDays: number }) {
    this.deps = deps;
  }

  async execute(): Promise<{ changeLogRows: number; sessions: number; orphanTasks: number; orphanFolders: number }> {
    const now = this.deps.clock.nowMs();
    return this.deps.uow.run(async (repos) => {
      let orphanTasks = 0;
      let orphanFolders = 0;
      for (const userId of await repos.users.listOrphanCleanupDue(now - ORPHAN_CLEANUP_EVERY_MS)) {
        const r = await cleanOrphans(repos, userId, now);
        orphanTasks += r.tasks;
        orphanFolders += r.folders;
        await repos.users.setOrphansCleanedAt(userId, now);
      }
      return {
        changeLogRows: await repos.changeLog.deleteOlderThan(now - this.deps.changeLogRetentionDays * DAY_MS),
        sessions: await repos.sessions.deleteExpired(now),
        orphanTasks,
        orphanFolders,
      };
    });
  }
}

/**
 * ORPHANS: soft-deleted tasks that nothing links to (no log, no past
 * priority list, no scheduled list: nothing can reach them any more) are
 * hard-deleted, with their diary notes. Then soft-deleted
 * folders that hold nothing (no task, live or deleted, no sub-folder) go
 * too, repeatedly, so an empty deleted tree disappears bottom-up. A deleted
 * folder that still holds a kept task stays: restoring the task needs it.
 */
export async function cleanOrphans(repos: Repositories, userId: string, nowMs: number): Promise<{ tasks: number; folders: number }> {
  const linked = await repos.logs.linkedTaskIds(userId);
  // Past priority lists link to their tasks too (Calendar → Priority opens them).
  for (const s of await repos.priorityHistory.listAll(userId)) for (const id of s.taskIds ?? []) if (id) linked.add(id);
  for (const slot of await repos.slots.listAll(userId)) {
    for (const e of [...slot.list.entries, ...(slot.restore?.entries ?? [])]) if (e.taskId) linked.add(e.taskId);
  }
  let tasks = 0;
  for (const t of await repos.tasks.listDeleted(userId)) {
    if (linked.has(t.id)) continue;
    if (await repos.placements.get(userId, t.id)) {
      await repos.placements.delete(userId, t.id);
      await repos.changeLog.append(userId, "placements", t.id, "delete", nowMs);
    }
    await repos.tasks.delete(userId, t.id);
    await repos.changeLog.append(userId, "tasks", t.id, "delete", nowMs);
    tasks++;
  }
  let folders = 0;
  for (let removed = true; removed; ) {
    removed = false;
    const all = await repos.folders.listAll(userId);
    const used = new Set<string>();
    for (const f of all) if (f.parentId) used.add(f.parentId);
    for (const t of await repos.tasks.listAll(userId)) if (t.folderId) used.add(t.folderId);
    for (const f of all) {
      if (f.deletedAt == null || used.has(f.id)) continue;
      await repos.folders.delete(userId, f.id);
      await repos.changeLog.append(userId, "folders", f.id, "delete", nowMs);
      folders++;
      removed = true;
    }
  }
  return { tasks, folders };
}
