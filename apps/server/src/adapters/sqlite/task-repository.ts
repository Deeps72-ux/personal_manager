import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { Flow, FlowFollow, Placement, Task, TaskMode, TaskNote, TaskPatch } from "@pm/shared";
import type { PlacementRepository, TaskRepository } from "../../ports/repositories.ts";
import { selectIn, type Row } from "./sql.ts";

const toTask = (r: Row): Task => ({
  id: r.id as string,
  title: r.title as string,
  description: (r.description as string | null) ?? null,
  dueDate: (r.due_date as string | null) ?? null,
  folderId: (r.folder_id as string | null) ?? null,
  folderRank: (r.folder_rank as string | null) ?? null,
  folderTop: r.folder_top === 1,
  ...(typeof r.flow === "string" ? { flow: JSON.parse(r.flow) as Flow } : {}),
  ...(typeof r.flow_follow === "string" ? { follow: JSON.parse(r.flow_follow) as FlowFollow } : {}),
  // Left out when not set, so devices on an older version still accept the row.
  ...(typeof r.mode === "string" ? { mode: r.mode as TaskMode } : {}),
  ...(typeof r.reason_log_id === "string" ? { reasonLogId: r.reason_log_id } : {}),
  ...(r.deleted_at === null || r.deleted_at === undefined ? {} : { deletedAt: Number(r.deleted_at) }),
  ...(typeof r.notes === "string" ? { notes: JSON.parse(r.notes) as TaskNote[] } : {}),
});

/** Patch field → column. A whitelist: nothing else can ever reach the SQL. */
const PATCH_COLUMNS = { title: "title", description: "description", dueDate: "due_date" } as const;

export class SqliteTaskRepository implements TaskRepository {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  async get(userId: string, id: string) {
    const r = this.db.prepare("SELECT * FROM tasks WHERE user_id = ? AND id = ?").get(userId, id) as Row | undefined;
    return r ? toTask(r) : null;
  }

  async getMany(userId: string, ids: readonly string[]) {
    return selectIn(this.db, (p) => `SELECT * FROM tasks WHERE user_id = ? AND id IN (${p})`, [userId], ids).map(toTask);
  }

  async listAll(userId: string) {
    return (this.db.prepare("SELECT * FROM tasks WHERE user_id = ? ORDER BY id").all(userId) as Row[]).map(toTask);
  }

  async insert(userId: string, t: Task) {
    this.db
      .prepare(
        "INSERT INTO tasks (user_id, id, title, description, due_date, folder_id, folder_rank, folder_top, flow, flow_follow, mode, reason_log_id, deleted_at, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        userId,
        t.id,
        t.title,
        t.description,
        t.dueDate,
        t.folderId ?? null,
        t.folderRank ?? null,
        t.folderTop ? 1 : 0,
        t.flow ? JSON.stringify(t.flow) : null,
        t.follow ? JSON.stringify(t.follow) : null,
        t.mode ?? null,
        t.reasonLogId ?? null,
        t.deletedAt ?? null,
        t.notes && t.notes.length > 0 ? JSON.stringify(t.notes) : null,
      );
  }

  async setDeletedAt(userId: string, id: string, deletedAt: number | null) {
    this.db.prepare("UPDATE tasks SET deleted_at = ? WHERE user_id = ? AND id = ?").run(deletedAt, userId, id);
  }

  async setNotes(userId: string, id: string, notes: readonly TaskNote[]) {
    this.db
      .prepare("UPDATE tasks SET notes = ? WHERE user_id = ? AND id = ?")
      .run(notes.length > 0 ? JSON.stringify(notes) : null, userId, id);
  }

  async listDeleted(userId: string) {
    return (this.db.prepare("SELECT * FROM tasks WHERE user_id = ? AND deleted_at IS NOT NULL ORDER BY id").all(userId) as Row[]).map(toTask);
  }

  async setMode(userId: string, id: string, mode: TaskMode) {
    this.db.prepare("UPDATE tasks SET mode = ? WHERE user_id = ? AND id = ?").run(mode, userId, id);
  }

  async setFlow(userId: string, id: string, flow: Flow | null) {
    this.db.prepare("UPDATE tasks SET flow = ? WHERE user_id = ? AND id = ?").run(flow ? JSON.stringify(flow) : null, userId, id);
  }

  async setFollow(userId: string, id: string, follow: FlowFollow | null) {
    this.db
      .prepare("UPDATE tasks SET flow_follow = ? WHERE user_id = ? AND id = ?")
      .run(follow ? JSON.stringify(follow) : null, userId, id);
  }

  async setFolder(userId: string, id: string, folderId: string | null, folderRank: string, folderTop: boolean) {
    this.db
      .prepare("UPDATE tasks SET folder_id = ?, folder_rank = ?, folder_top = ? WHERE user_id = ? AND id = ?")
      .run(folderId, folderRank, folderTop ? 1 : 0, userId, id);
  }

  async update(userId: string, id: string, patch: TaskPatch) {
    const sets: string[] = [];
    const values: SQLInputValue[] = [];
    for (const key of Object.keys(PATCH_COLUMNS) as (keyof typeof PATCH_COLUMNS)[]) {
      if (key in patch) {
        sets.push(`${PATCH_COLUMNS[key]} = ?`);
        values.push(patch[key] ?? null);
      }
    }
    if (sets.length === 0) return;
    this.db.prepare(`UPDATE tasks SET ${sets.join(", ")} WHERE user_id = ? AND id = ?`).run(...values, userId, id);
  }

  async delete(userId: string, id: string) {
    this.db.prepare("DELETE FROM tasks WHERE user_id = ? AND id = ?").run(userId, id);
  }
}

const toPlacement = (r: Row): Placement => ({
  taskId: r.task_id as string,
  rank: r.rank as string,
  queuedAt: r.queued_at === null || r.queued_at === undefined ? null : Number(r.queued_at),
  ...(r.user_rank === null || r.user_rank === undefined ? {} : { userRank: Number(r.user_rank) }),
  ...(r.own_rank === null || r.own_rank === undefined ? {} : { ownRank: Number(r.own_rank) === 1 }),
  ...(typeof r.row_id === "string" ? { rowId: r.row_id } : {}),
});

export class SqlitePlacementRepository implements PlacementRepository {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  async get(userId: string, taskId: string) {
    const r = this.db
      .prepare("SELECT * FROM placements WHERE user_id = ? AND task_id = ?")
      .get(userId, taskId) as Row | undefined;
    return r ? toPlacement(r) : null;
  }

  async getMany(userId: string, taskIds: readonly string[]) {
    return selectIn(
      this.db,
      (p) => `SELECT * FROM placements WHERE user_id = ? AND task_id IN (${p})`,
      [userId],
      taskIds,
    ).map(toPlacement);
  }

  async listAll(userId: string) {
    return (this.db.prepare("SELECT * FROM placements WHERE user_id = ? ORDER BY task_id").all(userId) as Row[]).map(
      toPlacement,
    );
  }

  async insert(userId: string, p: Placement) {
    this.db
      .prepare("INSERT INTO placements (user_id, task_id, rank, queued_at, user_rank, own_rank, row_id) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(userId, p.taskId, p.rank, p.queuedAt ?? null, p.userRank ?? null, p.ownRank ? 1 : null, p.rowId ?? null);
  }

  async setRowId(userId: string, taskId: string, rowId: string | null) {
    this.db.prepare("UPDATE placements SET row_id = ? WHERE user_id = ? AND task_id = ?").run(rowId, userId, taskId);
  }

  async setOwnRank(userId: string, taskId: string, ownRank: boolean) {
    this.db.prepare("UPDATE placements SET own_rank = ? WHERE user_id = ? AND task_id = ?").run(ownRank ? 1 : 0, userId, taskId);
  }

  async setUserRank(userId: string, taskId: string, userRank: number | null) {
    this.db.prepare("UPDATE placements SET user_rank = ? WHERE user_id = ? AND task_id = ?").run(userRank, userId, taskId);
  }

  async clearUserRanks(userId: string) {
    const rows = this.db
      .prepare("UPDATE placements SET user_rank = NULL WHERE user_id = ? AND user_rank IS NOT NULL RETURNING task_id")
      .all(userId) as Row[];
    return rows.map((r) => r.task_id as string).sort();
  }

  async setRank(userId: string, taskId: string, rank: string) {
    this.db.prepare("UPDATE placements SET rank = ? WHERE user_id = ? AND task_id = ?").run(rank, userId, taskId);
  }

  async setQueuedAt(userId: string, taskId: string, queuedAt: number | null) {
    this.db.prepare("UPDATE placements SET queued_at = ? WHERE user_id = ? AND task_id = ?").run(queuedAt, userId, taskId);
  }

  async delete(userId: string, taskId: string) {
    this.db.prepare("DELETE FROM placements WHERE user_id = ? AND task_id = ?").run(userId, taskId);
  }
}
