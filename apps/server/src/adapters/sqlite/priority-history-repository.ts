import type { DatabaseSync } from "node:sqlite";
import type { PrioritySnapshot, TaskMode } from "@pm/shared";
import type { PriorityHistoryRepository } from "../../ports/repositories.ts";
import { selectIn, type Row } from "./sql.ts";

const toSnapshot = (r: Row): PrioritySnapshot => ({
  id: r.id as string,
  at: Number(r.at),
  titles: JSON.parse(r.titles as string) as string[],
  ...(r.confirmed === null || r.confirmed === undefined ? {} : { confirmed: Number(r.confirmed) === 1 }),
  ...(r.ranks === null || r.ranks === undefined ? {} : { ranks: JSON.parse(r.ranks as string) as number[] }),
  ...(r.task_ids === null || r.task_ids === undefined ? {} : { taskIds: JSON.parse(r.task_ids as string) as (string | null)[] }),
  ...(r.folder_ids === null || r.folder_ids === undefined ? {} : { folderIds: JSON.parse(r.folder_ids as string) as (string | null)[] }),
  ...(r.modes === null || r.modes === undefined ? {} : { modes: JSON.parse(r.modes as string) as (TaskMode | null)[] }),
});

export class SqlitePriorityHistoryRepository implements PriorityHistoryRepository {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  async get(userId: string, id: string) {
    const r = this.db.prepare("SELECT * FROM priority_history WHERE user_id = ? AND id = ?").get(userId, id) as
      | Row
      | undefined;
    return r ? toSnapshot(r) : null;
  }

  async getMany(userId: string, ids: readonly string[]) {
    return selectIn(this.db, (p) => `SELECT * FROM priority_history WHERE user_id = ? AND id IN (${p})`, [userId], ids).map(
      toSnapshot,
    );
  }

  async listAll(userId: string) {
    return (
      this.db.prepare("SELECT * FROM priority_history WHERE user_id = ? ORDER BY at, id").all(userId) as Row[]
    ).map(toSnapshot);
  }

  async insert(userId: string, s: PrioritySnapshot) {
    this.db
      .prepare(
        "INSERT INTO priority_history (user_id, id, at, titles, confirmed, ranks, task_ids, folder_ids, modes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        userId,
        s.id,
        s.at,
        JSON.stringify(s.titles),
        s.confirmed === true ? 1 : s.confirmed === false ? 0 : null,
        s.ranks ? JSON.stringify(s.ranks) : null,
        s.taskIds ? JSON.stringify(s.taskIds) : null,
        s.folderIds ? JSON.stringify(s.folderIds) : null,
        s.modes ? JSON.stringify(s.modes) : null,
      );
  }
}
