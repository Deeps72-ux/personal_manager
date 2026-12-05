/**
 * Ports of the SERVER PORTAL: what its rules (application/portal) need from
 * the outside world. The rules use ONLY these interfaces; the SQLite store,
 * the settings.env file and the backup job are adapters that implement them
 * (wired in container.ts).
 *
 *   application/portal/portal.ts ──uses──► ports/portal.ts ◄──implements── adapters/…
 */
import type { PortalAccount, PortalBackup, PortalPermission, PortalRole, PortalStatus } from "@pm/shared";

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

export interface RolePermissions {
  admin: PortalPermission[];
  viewer: PortalPermission[];
}

/**
 * Storage for portal users, their sessions, role permissions, and the
 * read-only views across ALL app accounts (devices, account counts).
 * The one place that reads across users, on purpose: only the portal uses it.
 */
export interface PortalRepository {
  // portal users
  countUsers(): Promise<number>;
  countOwners(): Promise<number>;
  listUsers(): Promise<PortalUserRecord[]>;
  findUserByName(username: string): Promise<PortalUserRecord | null>;
  findUser(id: string): Promise<PortalUserRecord | null>;
  insertUser(u: PortalUserRecord): Promise<void>;
  setRole(id: string, role: PortalRole): Promise<void>;
  setPassword(id: string, passwordHash: string, mustChange: boolean): Promise<void>;
  deleteUser(id: string): Promise<void>;
  // portal sessions
  insertSession(tokenHash: string, userId: string, expiresAt: number): Promise<void>;
  /** The session's user if it has not expired, and slide its expiry to `slideTo`. */
  useSession(tokenHash: string, now: number, slideTo: number): Promise<PortalUserRecord | null>;
  deleteSession(tokenHash: string): Promise<void>;
  /** Sign a portal user out everywhere, but `keep` (their current session). */
  deleteSessionsOf(userId: string, keep?: string | null): Promise<void>;
  deleteExpiredSessions(now: number): Promise<number>;
  // role permissions
  rolePermissions(): Promise<RolePermissions>;
  setRolePermissions(role: "admin" | "viewer", permissions: readonly PortalPermission[]): Promise<void>;
  // devices and accounts (all app accounts: counts and device facts only)
  listDevices(now: number): Promise<DeviceRecord[]>;
  findDeviceToken(deviceId: string): Promise<string | null>;
  deleteDeviceSession(tokenHash: string): Promise<void>;
  setDeviceNickname(tokenHash: string, nickname: string | null): Promise<void>;
  listAccounts(now: number): Promise<PortalAccount[]>;
}

/** Server settings the portal changes while the server runs (no restart). */
export interface LiveSettings {
  allowSignUp: boolean;
  ollamaModel: string;
  backupKeep: number;
}

export interface LiveSettingsSource {
  get(): LiveSettings;
  /** Validates and saves; throws on invalid values. */
  save(patch: Partial<LiveSettings>): LiveSettings;
  /** Where they are kept (null: memory only). */
  readonly file: string | null;
}

/** The database backups: list them, and make one now. */
export interface BackupService {
  readonly dir: string | null;
  /** Newest first. */
  list(): PortalBackup[];
  /** Resolves with the backup job's output line. */
  runNow(): Promise<string>;
}

/** Facts about the server and the Mac it runs on. */
export interface ServerStatusSource {
  get(): Promise<PortalStatus>;
}

/** What the portal needs from live device tracking. */
export interface OnlineDevices {
  /** Token hashes with a live-sync stream open right now. */
  onlineSessions(): Set<string>;
  /** Cut a device's live-sync stream (after it was signed out). */
  disconnect(tokenHash: string): void;
}
