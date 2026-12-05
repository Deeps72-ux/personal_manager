import type { Change, Flow, Task, TaskPatch } from "@pm/shared";
import type { LocalTx } from "./ports.ts";

/**
 * Applies a change to the LOCAL copy. Used in two places:
 *   1. when the user acts (optimistic update, before the server knows),
 *   2. after a pull, to re-apply changes still waiting in the outbox
 *      ("rebase"), so a pull never visually undoes your unsynced edits.
 * Mirrors the server's handlers, minus the change_log bookkeeping.
 */
export async function applyChangeLocally(tx: LocalTx, change: Change): Promise<void> {
  switch (change.op) {
    case "createTask":
      await tx.putTask(change.task);
      if (change.rank !== null && change.rank !== undefined) await tx.putPlacement({ taskId: change.task.id, rank: change.rank });
      return;
    case "addTaskToList": {
      const task = await tx.getTask(change.taskId);
      // A deleted card never goes on the list (same rule as the server).
      if (task && task.deletedAt == null) await tx.putPlacement({ taskId: change.taskId, rank: change.rank });
      return;
    }
    case "removeFromList":
      await tx.deletePlacement(change.taskId);
      return;
    case "setFolderListRank": {
      const f = await tx.getFolder(change.folderId);
      if (f) await tx.putFolder({ ...f, listRank: change.rank, ...(change.rank === null ? { listUserRank: null } : {}) });
      return;
    }
    case "setFolderUserRank": {
      const f = await tx.getFolder(change.folderId);
      if (f) await tx.putFolder({ ...f, listUserRank: change.userRank });
      return;
    }
    case "updateTask": {
      const task = await tx.getTask(change.taskId);
      if (task) await tx.putTask(patchTask(task, change.patch));
      return;
    }
    case "setTaskFlow": {
      const task = await tx.getTask(change.taskId);
      if (task) await tx.putTask(withFlow(task, change.flow && change.flow.nodes.length > 0 ? change.flow : null));
      return;
    }
    case "setTaskFollow": {
      const task = await tx.getTask(change.taskId);
      if (task) {
        const { follow: _, ...rest } = task;
        await tx.putTask(change.follow ? { ...rest, follow: change.follow } : rest);
      }
      return;
    }
    case "moveTask": {
      const p = await tx.getPlacement(change.taskId);
      if (p) await tx.putPlacement({ ...p, rank: change.rank });
      return;
    }
    case "deleteTask":
      await tx.deletePlacement(change.taskId);
      await tx.deleteTask(change.taskId);
      return;
    case "setTaskDeleted": {
      const task = await tx.getTask(change.taskId);
      if (!task) return;
      if (change.deletedAt !== null) {
        await tx.deletePlacement(change.taskId); // it leaves the PRIORITY list and the queue
        if (task.deletedAt == null) await tx.putTask({ ...task, deletedAt: change.deletedAt });
      } else if (task.deletedAt != null) {
        const { deletedAt: _, ...rest } = task;
        await tx.putTask(rest);
      }
      return;
    }
    case "saveTaskNote": {
      const task = await tx.getTask(change.taskId);
      if (!task) return;
      const notes = [...(task.notes ?? []).filter((n) => n.id !== change.note.id), change.note];
      notes.sort((a, b) => a.atMs - b.atMs || (a.id < b.id ? -1 : 1));
      await tx.putTask({ ...task, notes });
      return;
    }
    case "deleteTaskNote": {
      const task = await tx.getTask(change.taskId);
      if (!task?.notes?.some((n) => n.id === change.noteId)) return;
      const notes = task.notes.filter((n) => n.id !== change.noteId);
      const { notes: _, ...rest } = task;
      await tx.putTask(notes.length > 0 ? { ...rest, notes } : rest);
      return;
    }
    case "createLog": {
      const purged = await tx.getPurgedBefore();
      if (!purged || change.entry.day >= purged) await tx.putLog(change.entry);
      return;
    }
    case "deleteLog":
      await tx.deleteLog(change.logId);
      return;
    case "setTaskRank": {
      const p = await tx.getPlacement(change.taskId);
      if (p) await tx.putPlacement({ ...p, userRank: change.userRank });
      return;
    }
    case "setTaskOwnRank": {
      const p = await tx.getPlacement(change.taskId);
      if (p) await tx.putPlacement({ ...p, ownRank: change.ownRank });
      return;
    }
    case "setTaskMode": {
      const task = await tx.getTask(change.taskId);
      if (task) await tx.putTask({ ...task, mode: change.mode });
      return;
    }
    case "setTaskRow": {
      const p = await tx.getPlacement(change.taskId);
      if (p) await tx.putPlacement({ ...p, rowId: change.rowId });
      return;
    }
    case "setLogReason": {
      const log = await tx.getLog(change.logId);
      if (log) await tx.putLog({ ...log, reason: change.reason });
      return;
    }
    case "saveSlot":
      await tx.putSlot(change.slot);
      return;
    case "deleteSlot":
      await tx.deleteSlot(change.slotId);
      return;
    case "hideActivity":
      await tx.putHidden(change.hidden);
      return;
    case "unhideActivity":
      await tx.deleteHidden(change.hiddenId);
      return;
    case "clearTaskRanks":
      for (const p of await tx.listPlacements()) {
        if (p.userRank !== null && p.userRank !== undefined) await tx.putPlacement({ ...p, userRank: null });
      }
      for (const f of await tx.listFolders()) {
        if (f.listUserRank !== null && f.listUserRank !== undefined) await tx.putFolder({ ...f, listUserRank: null });
      }
      return;
    case "setFolderPriority": {
      const f = await tx.getFolder(change.folderId);
      if (f) await tx.putFolder({ ...f, priority: change.priority });
      return;
    }
    case "queueTask": {
      const p = await tx.getPlacement(change.taskId);
      if (p && (p.queuedAt === null || p.queuedAt === undefined)) await tx.putPlacement({ ...p, queuedAt: change.queuedAt });
      return;
    }
    case "dequeueTask": {
      const p = await tx.getPlacement(change.taskId);
      if (p && (await tx.getTask(change.taskId))?.deletedAt == null) await tx.putPlacement({ ...p, rank: change.rank, queuedAt: null });
      return;
    }
    case "recordPriority":
      await tx.putSnapshot(change.snapshot);
      return;
    case "setTimerStart": {
      // The latest start wins, in any order (same rule as the server).
      const current = await tx.getTimerStart();
      await tx.setTimerStart(current === null ? change.startMs : Math.max(current, change.startMs));
      return;
    }
    case "createFolder":
      await tx.putFolder(change.folder);
      return;
    case "renameFolder": {
      const f = await tx.getFolder(change.folderId);
      if (f) await tx.putFolder({ ...f, name: change.name });
      return;
    }
    case "moveFolder": {
      const f = await tx.getFolder(change.folderId);
      // Same refusal as the server: never put a folder inside itself.
      if (f && !(change.parentId !== null && (await isSelfOrAncestor(tx, f.id, change.parentId)))) {
        await tx.putFolder({ ...f, parentId: change.parentId, rank: change.rank, top: change.top ?? false });
      }
      return;
    }
    case "deleteFolder":
      await tx.deleteFolder(change.folderId);
      return;
    case "setFolderDeleted": {
      const f = await tx.getFolder(change.folderId);
      if (!f) return;
      if (change.deletedAt !== null) {
        // Off the PRIORITY list too (same as the server).
        await tx.putFolder({ ...f, deletedAt: f.deletedAt ?? change.deletedAt, ...(f.listRank != null ? { listRank: null, listUserRank: null } : {}) });
      } else if (f.deletedAt != null) {
        const { deletedAt: _, ...rest } = f;
        await tx.putFolder(rest);
      }
      return;
    }
    case "setTaskFolder": {
      const task = await tx.getTask(change.taskId);
      if (task) {
        await tx.putTask({ ...task, folderId: change.folderId, folderRank: change.folderRank, folderTop: change.folderTop ?? false });
      }
      return;
    }
    case "purgeLogsBefore": {
      const purged = await tx.getPurgedBefore();
      const guard = purged && purged > change.before ? purged : change.before;
      await tx.deleteLogsBefore(guard);
      await tx.setPurgedBefore(guard);
      return;
    }
  }
}

async function isSelfOrAncestor(tx: LocalTx, folderId: string, target: string): Promise<boolean> {
  const seen = new Set<string>();
  for (let id: string | null = target; id !== null && !seen.has(id); ) {
    if (id === folderId) return true;
    seen.add(id);
    id = (await tx.getFolder(id))?.parentId ?? null;
  }
  return false;
}

/** The task with this flowchart (null: none, the field left out). */
function withFlow(task: Task, flow: Flow | null): Task {
  const { flow: _, ...rest } = task;
  return flow ? { ...rest, flow } : rest;
}

/** Field-level patch: only fields present in the patch change. */
function patchTask(task: Task, patch: TaskPatch): Task {
  return {
    ...task,
    ...(patch.title !== undefined && { title: patch.title }),
    ...(patch.description !== undefined && { description: patch.description }),
    ...(patch.dueDate !== undefined && { dueDate: patch.dueDate }),
  };
}
