/**
 * Storage for the SERVER PORTAL: portal users, their sessions, role
 * permissions, and the read-only views across ALL app accounts that only
 * the portal needs (devices, account counts).
 *
 * This is the one place that reads across users, on purpose: it is never
 * used by the app's API, only by the Mac-only portal. It returns counts and
 * device facts, never task titles, notes or log contents.
 *
 * Every call goes through `queue` (the unit of work's queue), so portal
 * reads and writes never run inside an app request's open transaction.
 */
import type { DatabaseSync } from "node:sqlite";
import type { PortalAccount, PortalPermission, PortalRole } from "@pm/shared";
import type { Row } from "./sql.ts";

export interface PortalUserRecord {
  id: string;
  username: string;
  passwordHash: string;
  role: PortalRole;
  mustChangePassword: boolean;
  createdAt: number;
}

/** A device = a login session; `id` is a short public id derived from the session's token hash. */
export interface DeviceRecord {
  id: string;
  tokenHash: string;
  username: string;
  nickname: string | null;
  userAgent: string | null;
  appVersion: string | null;
  createdAt: number | null;
  lastSeenAt: number | null;
  lastSyncAt: number | null;
  lastPushed: number | null;
  lastPulled: number | null;
  lastError: string | null;
  lastErrorAt: number | null;
  expiresAt: number;
}

const DEVICE_ID_LEN = 16;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));

const toUser = (r: Row): PortalUserRecord => ({
  id: String(r.id),
  username: String(r.username),
  passwordHash: String(r.password_hash),
  role: r.role as PortalRole,
  mustChangePassword: Number(r.must_change_password) === 1,
  createdAt: Number(r.created_at),
});

export class PortalStore {
  private readonly db: DatabaseSync;
  private readonly queue: <T>(fn: () => T) => Promise<T>;

  constructor(db: DatabaseSync, queue: <T>(fn: () => T) => Promise<T>) {
    this.db = db;
    this.queue = queue;
  }

  // ── portal users ──
  countUsers() {
    return this.queue(() => Number((this.db.prepare("SELECT count(*) AS n FROM portal_users").get() as Row).n));
  }
  countOwners() {
    return this.queue(() => Number((this.db.prepare("SELECT count(*) AS n FROM portal_users WHERE role = 'owner'").get() as Row).n));
  }
  listUsers() {
    return this.queue(() => (this.db.prepare("SELECT * FROM portal_users ORDER BY username").all() as Row[]).map(toUser));
  }
  findUserByName(username: string) {
    return this.queue(() => {
      const r = this.db.prepare("SELECT * FROM portal_users WHERE username = ?").get(username) as Row | undefined;
      return r ? toUser(r) : null;
    });
  }
  findUser(id: string) {
    return this.queue(() => {
      const r = this.db.prepare("SELECT * FROM portal_users WHERE id = ?").get(id) as Row | undefined;
      return r ? toUser(r) : null;
    });
  }
  insertUser(u: PortalUserRecord) {
    return this.queue(() => {
      this.db
        .prepare("INSERT INTO portal_users (id, username, password_hash, role, must_change_password, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(u.id, u.username, u.passwordHash, u.role, u.mustChangePassword ? 1 : 0, u.createdAt);
    });
  }
  setRole(id: string, role: PortalRole) {
    return this.queue(() => void this.db.prepare("UPDATE portal_users SET role = ? WHERE id = ?").run(role, id));
  }
  setPassword(id: string, passwordHash: string, mustChange: boolean) {
    return this.queue(() => {
      this.db.prepare("UPDATE portal_users SET password_hash = ?, must_change_password = ? WHERE id = ?").run(passwordHash, mustChange ? 1 : 0, id);
    });
  }
  deleteUser(id: string) {
    return this.queue(() => void this.db.prepare("DELETE FROM portal_users WHERE id = ?").run(id));
  }

  // ── portal sessions ──
  insertSession(tokenHash: string, userId: string, expiresAt: number) {
    return this.queue(() => {
      this.db.prepare("INSERT INTO portal_sessions (token_hash, portal_user_id, expires_at) VALUES (?, ?, ?)").run(tokenHash, userId, expiresAt);
    });
  }
  /** The session's user if it has not expired, and slide its expiry to `slideTo`. */
  useSession(tokenHash: string, now: number, slideTo: number) {
    return this.queue(() => {
      const r = this.db
        .prepare("SELECT u.* FROM portal_sessions s JOIN portal_users u ON u.id = s.portal_user_id WHERE s.token_hash = ? AND s.expires_at > ?")
        .get(tokenHash, now) as Row | undefined;
      if (!r) return null;
      this.db.prepare("UPDATE portal_sessions SET expires_at = ? WHERE token_hash = ?").run(slideTo, tokenHash);
      return toUser(r);
    });
  }
  deleteSession(tokenHash: string) {
    return this.queue(() => void this.db.prepare("DELETE FROM portal_sessions WHERE token_hash = ?").run(tokenHash));
  }
  /** Sign a portal user out everywhere, but `keep` (their current session, after a password change). */
  deleteSessionsOf(userId: string, keep: string | null = null) {
    return this.queue(() => {
      this.db.prepare("DELETE FROM portal_sessions WHERE portal_user_id = ? AND token_hash IS NOT ?").run(userId, keep);
    });
  }
  deleteExpiredSessions(now: number) {
    return this.queue(() => Number(this.db.prepare("DELETE FROM portal_sessions WHERE expires_at <= ?").run(now).changes));
  }

  // ── role permissions ──
  rolePermissions() {
    return this.queue(() => {
      const out: { admin: PortalPermission[]; viewer: PortalPermission[] } = { admin: [], viewer: [] };
      for (const r of this.db.prepare("SELECT role, permission FROM portal_role_permissions ORDER BY permission").all() as Row[]) {
        out[r.role as "admin" | "viewer"].push(r.permission as PortalPermission);
      }
      return out;
    });
  }
  setRolePermissions(role: "admin" | "viewer", permissions: readonly PortalPermission[]) {
    return this.queue(() => {
      this.db.prepare("DELETE FROM portal_role_permissions WHERE role = ?").run(role);
      const ins = this.db.prepare("INSERT INTO portal_role_permissions (role, permission) VALUES (?, ?)");
      for (const p of new Set(permissions)) ins.run(role, p);
    });
  }

  // ── across all app accounts (read-only views + device actions) ──
  listDevices(now: number) {
    return this.queue(() =>
      (
        this.db
          .prepare(
            `SELECT s.*, u.username FROM sessions s JOIN users u ON u.id = s.user_id
             WHERE s.expires_at > ? ORDER BY coalesce(s.last_seen_at, s.created_at, 0) DESC`,
          )
          .all(now) as Row[]
      ).map(
        (r): DeviceRecord => ({
          id: String(r.token_hash).slice(0, DEVICE_ID_LEN),
          tokenHash: String(r.token_hash),
          username: String(r.username),
          nickname: str(r.nickname),
          userAgent: str(r.user_agent),
          appVersion: str(r.app_version),
          createdAt: num(r.created_at),
          lastSeenAt: num(r.last_seen_at),
          lastSyncAt: num(r.last_sync_at),
          lastPushed: num(r.last_pushed),
          lastPulled: num(r.last_pulled),
          lastError: str(r.last_error),
          lastErrorAt: num(r.last_error_at),
          expiresAt: Number(r.expires_at),
        }),
      ),
    );
  }
  /** The session behind a device id (null if none or ambiguous). */
  findDeviceToken(deviceId: string) {
    return this.queue(() => {
      if (!/^[0-9a-f]{16}$/.test(deviceId)) return null;
      const rows = this.db.prepare("SELECT token_hash FROM sessions WHERE substr(token_hash, 1, 16) = ?").all(deviceId) as Row[];
      return rows.length === 1 ? String(rows[0]!.token_hash) : null;
    });
  }
  deleteDeviceSession(tokenHash: string) {
    return this.queue(() => void this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash));
  }
  setDeviceNickname(tokenHash: string, nickname: string | null) {
    return this.queue(() => void this.db.prepare("UPDATE sessions SET nickname = ? WHERE token_hash = ?").run(nickname, tokenHash));
  }
  /** Per app account: counts only (never contents). */
  listAccounts(now: number) {
    return this.queue(() =>
      (
        this.db
          .prepare(
            `SELECT u.id, u.username,
               (SELECT count(*) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > ?) AS devices,
               (SELECT count(*) FROM tasks t WHERE t.user_id = u.id AND t.deleted_at IS NULL) AS tasks,
               (SELECT count(*) FROM log_entries l WHERE l.user_id = u.id) AS logs,
               (SELECT coalesce(sum(l.seconds), 0) FROM log_entries l WHERE l.user_id = u.id) AS seconds,
               (SELECT coalesce(sum(length(t.title) + coalesce(length(t.description), 0) + coalesce(length(t.notes), 0) + coalesce(length(t.flow), 0) + 64), 0)
                  FROM tasks t WHERE t.user_id = u.id)
               + (SELECT coalesce(sum(length(l.task_title) + coalesce(length(l.reason), 0) + 96), 0) FROM log_entries l WHERE l.user_id = u.id)
               + (SELECT coalesce(sum(length(h.titles) + 64), 0) FROM priority_history h WHERE h.user_id = u.id) AS bytes,
               (SELECT max(s.last_seen_at) FROM sessions s WHERE s.user_id = u.id) AS last_active
             FROM users u ORDER BY u.username`,
          )
          .all(now) as Row[]
      ).map(
        (r): PortalAccount => ({
          id: String(r.id),
          username: String(r.username),
          devices: Number(r.devices),
          tasks: Number(r.tasks),
          logs: Number(r.logs),
          secondsLogged: Number(r.seconds),
          approxBytes: Number(r.bytes),
          lastActiveAt: num(r.last_active),
        }),
      ),
    );
  }
}
