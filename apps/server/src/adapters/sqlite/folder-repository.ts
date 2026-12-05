import type { DatabaseSync } from "node:sqlite";
import type { Folder } from "@pm/shared";
import type { FolderRepository } from "../../ports/repositories.ts";
import { selectIn, type Row } from "./sql.ts";

const toFolder = (r: Row): Folder => ({
  id: r.id as string,
  name: r.name as string,
  parentId: (r.parent_id as string | null) ?? null,
  rank: r.rank as string,
  top: r.top === 1,
  ...(r.priority === null || r.priority === undefined ? {} : { priority: Number(r.priority) }),
  ...(r.list_rank === null || r.list_rank === undefined ? {} : { listRank: r.list_rank as string }),
  ...(r.list_user_rank === null || r.list_user_rank === undefined ? {} : { listUserRank: Number(r.list_user_rank) }),
  ...(r.deleted_at === null || r.deleted_at === undefined ? {} : { deletedAt: Number(r.deleted_at) }),
});

export class SqliteFolderRepository implements FolderRepository {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  async get(userId: string, id: string) {
    const r = this.db.prepare("SELECT * FROM folders WHERE user_id = ? AND id = ?").get(userId, id) as Row | undefined;
    return r ? toFolder(r) : null;
  }

  async getMany(userId: string, ids: readonly string[]) {
    return selectIn(this.db, (p) => `SELECT * FROM folders WHERE user_id = ? AND id IN (${p})`, [userId], ids).map(toFolder);
  }

  async listAll(userId: string) {
    return (this.db.prepare("SELECT * FROM folders WHERE user_id = ? ORDER BY id").all(userId) as Row[]).map(toFolder);
  }

  async insert(userId: string, f: Folder) {
    this.db
      .prepare(
        "INSERT INTO folders (user_id, id, name, parent_id, rank, top, priority, list_rank, list_user_rank, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(userId, f.id, f.name, f.parentId, f.rank, f.top ? 1 : 0, f.priority ?? null, f.listRank ?? null, f.listUserRank ?? null, f.deletedAt ?? null);
  }

  async setDeletedAt(userId: string, id: string, deletedAt: number | null) {
    this.db.prepare("UPDATE folders SET deleted_at = ? WHERE user_id = ? AND id = ?").run(deletedAt, userId, id);
  }

  async rename(userId: string, id: string, name: string) {
    this.db.prepare("UPDATE folders SET name = ? WHERE user_id = ? AND id = ?").run(name, userId, id);
  }

  async move(userId: string, id: string, parentId: string | null, rank: string, top: boolean) {
    this.db
      .prepare("UPDATE folders SET parent_id = ?, rank = ?, top = ? WHERE user_id = ? AND id = ?")
      .run(parentId, rank, top ? 1 : 0, userId, id);
  }

  async setPriority(userId: string, id: string, priority: number | null) {
    this.db.prepare("UPDATE folders SET priority = ? WHERE user_id = ? AND id = ?").run(priority, userId, id);
  }

  async setListRank(userId: string, id: string, rank: string | null) {
    // Off the list: its typed rank goes too.
    this.db
      .prepare("UPDATE folders SET list_rank = ?, list_user_rank = CASE WHEN ? IS NULL THEN NULL ELSE list_user_rank END WHERE user_id = ? AND id = ?")
      .run(rank, rank, userId, id);
  }

  async setListUserRank(userId: string, id: string, userRank: number | null) {
    this.db.prepare("UPDATE folders SET list_user_rank = ? WHERE user_id = ? AND id = ?").run(userRank, userId, id);
  }

  async clearListUserRanks(userId: string) {
    const rows = this.db
      .prepare("UPDATE folders SET list_user_rank = NULL WHERE user_id = ? AND list_user_rank IS NOT NULL RETURNING id")
      .all(userId) as Row[];
    return rows.map((r) => r.id as string);
  }

  async delete(userId: string, id: string) {
    this.db.prepare("DELETE FROM folders WHERE user_id = ? AND id = ?").run(userId, id);
  }
}
