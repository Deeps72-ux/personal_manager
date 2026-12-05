/**
 * The SERVER PORTAL's rules: who may sign in, what each role may do, and
 * what the overview shows. Transport-free (the admin HTTP app and the
 * terminal command both use it).
 *
 * Rules that keep the portal safe:
 *   - OWNERS can do everything; that is fixed. Owners set what ADMINS and
 *     VIEWERS may do.
 *   - Only owners create, change or remove owners, and only owners change
 *     role permissions.
 *   - The last owner can't be removed or demoted, and nobody removes themselves.
 *   - A temporary password (new user, reset) must be changed at the next sign-in.
 *   - Sessions end after PORTAL_IDLE_MS without use.
 */
import {
  PORTAL_PERMISSIONS,
  PortalPasswordSchema,
  PortalUsernameSchema,
  type AppConfig,
  type PortalMe,
  type PortalOverview,
  type PortalPermission,
  type PortalRole,
  type PortalUser,
  type PortalUsers,
} from "@pm/shared";
import type { DeviceTracker } from "../devices/device-tracker.ts";
import type { PortalStore, PortalUserRecord } from "../../adapters/sqlite/portal-store.ts";
import type { AppConfigSource, Clock, IdGenerator, PasswordHasher, TokenService } from "../../ports/services.ts";
import type { LiveSettings } from "../../adapters/config/server-settings.ts";

export class PortalError extends Error {
  readonly status: 400 | 401 | 403 | 404 | 409 | 500;
  constructor(status: 400 | 401 | 403 | 404 | 409 | 500, message: string) {
    super(message);
    this.status = status;
  }
}

export interface PortalDeps {
  store: PortalStore;
  hasher: PasswordHasher;
  tokens: TokenService;
  ids: IdGenerator;
  clock: Clock;
  idleMs: number;
  appConfig: AppConfigSource;
  settings: { get(): LiveSettings; save(patch: Partial<LiveSettings>): LiveSettings; readonly file: string | null };
  devices: DeviceTracker;
  backups: { readonly dir: string | null; list(): PortalOverview["backups"]; runNow(): Promise<string> };
  status: () => Promise<PortalOverview["status"]>;
}

/** A signed-in portal user and what they may do. */
export interface Actor {
  user: PortalUserRecord;
  permissions: Set<PortalPermission>;
}

export class Portal {
  private readonly d: PortalDeps;
  constructor(deps: PortalDeps) {
    this.d = deps;
  }

  // ── sign-in ──
  async login(username: string, password: string): Promise<{ token: string; me: PortalMe }> {
    const user = await this.d.store.findUserByName(username);
    // Verify even without a user, so timing does not tell which usernames exist.
    const ok = await this.d.hasher.verify(user?.passwordHash ?? "plain:\u0000", password);
    if (!user || !ok) throw new PortalError(401, "Wrong username or password");
    const token = this.d.tokens.generate();
    const now = this.d.clock.nowMs();
    await this.d.store.deleteExpiredSessions(now);
    await this.d.store.insertSession(this.d.tokens.hash(token), user.id, now + this.d.idleMs);
    return { token, me: await this.me(await this.actorOf(user)) };
  }

  /** The signed-in user behind a token (slides the idle timeout). */
  async authenticate(token: string | undefined): Promise<Actor> {
    if (!token) throw new PortalError(401, "Not signed in");
    const now = this.d.clock.nowMs();
    const user = await this.d.store.useSession(this.d.tokens.hash(token), now, now + this.d.idleMs);
    if (!user) throw new PortalError(401, "Signed out (idle too long?)");
    return this.actorOf(user);
  }

  logout(token: string) {
    return this.d.store.deleteSession(this.d.tokens.hash(token));
  }

  async me(a: Actor): Promise<PortalMe> {
    return {
      id: a.user.id,
      username: a.user.username,
      role: a.user.role,
      permissions: PORTAL_PERMISSIONS.filter((p) => a.permissions.has(p)),
      mustChangePassword: a.user.mustChangePassword,
    };
  }

  async changePassword(a: Actor, token: string, current: string, next: string) {
    if (!(await this.d.hasher.verify(a.user.passwordHash, current))) throw new PortalError(400, "The current password is wrong");
    const pw = parse(PortalPasswordSchema, next);
    if (pw === current) throw new PortalError(400, "Pick a password different from the current one");
    await this.d.store.setPassword(a.user.id, await this.d.hasher.hash(pw), false);
    await this.d.store.deleteSessionsOf(a.user.id, this.d.tokens.hash(token)); // other sessions end
  }

  // ── overview (everyone may look) ──
  async overview(a: Actor): Promise<PortalOverview> {
    this.ready(a);
    const now = this.d.clock.nowMs();
    const online = this.d.devices.onlineSessions();
    const devices = (await this.d.store.listDevices(now)).map(({ tokenHash, ...d }) => ({ ...d, online: online.has(tokenHash) }));
    return {
      now,
      status: await this.d.status(),
      devices,
      accounts: await this.d.store.listAccounts(now),
      config: this.d.appConfig.get(),
      settings: this.d.settings.get(),
      backups: this.d.backups.list(),
    };
  }

  // ── changes, each behind its permission ──
  saveConfig(a: Actor, next: AppConfig): AppConfig {
    this.need(a, "thresholds");
    try {
      return this.d.appConfig.save(next);
    } catch (err) {
      throw new PortalError(400, err instanceof Error ? err.message : "invalid thresholds");
    }
  }

  /** Sign-up and the photo model. (How many backups to keep is under backups: saveBackupKeep.) */
  saveSettings(a: Actor, patch: { allowSignUp?: boolean; ollamaModel?: string }): LiveSettings {
    this.need(a, "settings");
    try {
      return this.d.settings.save(patch);
    } catch (err) {
      throw new PortalError(400, err instanceof Error ? err.message : "invalid settings");
    }
  }

  saveBackupKeep(a: Actor, backupKeep: number): LiveSettings {
    this.need(a, "backups");
    if (!Number.isInteger(backupKeep) || backupKeep < 1 || backupKeep > 1000) throw new PortalError(400, "Keep between 1 and 1000 backups");
    return this.d.settings.save({ backupKeep });
  }

  runBackup(a: Actor): Promise<string> {
    this.need(a, "backups");
    return this.d.backups.runNow().catch((err: unknown) => {
      throw new PortalError(500, err instanceof Error ? err.message : "backup failed");
    });
  }

  /** End a device's session: its next request is refused and it signs out. */
  async signOutDevice(a: Actor, deviceId: string) {
    this.need(a, "devices");
    const tokenHash = await this.d.store.findDeviceToken(deviceId);
    if (!tokenHash) throw new PortalError(404, "No such device (already signed out?)");
    await this.d.store.deleteDeviceSession(tokenHash);
    this.d.devices.disconnect(tokenHash);
  }

  async renameDevice(a: Actor, deviceId: string, nickname: string | null) {
    this.need(a, "devices");
    const tokenHash = await this.d.store.findDeviceToken(deviceId);
    if (!tokenHash) throw new PortalError(404, "No such device");
    const name = nickname?.trim() ? nickname.trim().slice(0, 60) : null;
    await this.d.store.setDeviceNickname(tokenHash, name);
  }

  // ── portal users ──
  async users(a: Actor): Promise<PortalUsers> {
    this.need(a, "users");
    return { users: (await this.d.store.listUsers()).map(publicUser), roles: await this.d.store.rolePermissions() };
  }

  /** New portal user with a temporary password (they pick their own at first sign-in). */
  async createUser(a: Actor, input: { username: string; role: PortalRole; password: string }): Promise<PortalUser> {
    this.need(a, "users");
    if (input.role === "owner") this.ownerOnly(a, "Only owners can create owners");
    return publicUser(await this.addUser(input, true));
  }

  async setUserRole(a: Actor, userId: string, role: PortalRole) {
    this.need(a, "users");
    const target = await this.target(userId);
    if (target.role === "owner" || role === "owner") this.ownerOnly(a, "Only owners can change owners");
    if (target.role === "owner" && role !== "owner" && (await this.d.store.countOwners()) <= 1) {
      throw new PortalError(409, "This is the last owner: make someone else an owner first");
    }
    await this.d.store.setRole(userId, role);
  }

  async resetPassword(a: Actor, userId: string, password: string) {
    this.need(a, "users");
    const target = await this.target(userId);
    if (target.role === "owner") this.ownerOnly(a, "Only owners can reset an owner's password");
    await this.d.store.setPassword(userId, await this.d.hasher.hash(parse(PortalPasswordSchema, password)), true);
    await this.d.store.deleteSessionsOf(userId);
  }

  async deleteUser(a: Actor, userId: string) {
    this.need(a, "users");
    if (userId === a.user.id) throw new PortalError(409, "You can't remove yourself");
    const target = await this.target(userId);
    if (target.role === "owner") {
      this.ownerOnly(a, "Only owners can remove owners");
      if ((await this.d.store.countOwners()) <= 1) throw new PortalError(409, "This is the last owner");
    }
    await this.d.store.deleteUser(userId);
  }

  async setRolePermissions(a: Actor, role: "admin" | "viewer", permissions: readonly PortalPermission[]) {
    this.ready(a);
    this.ownerOnly(a, "Only owners can change what a role may do");
    await this.d.store.setRolePermissions(role, permissions);
  }

  // ── terminal command (deploy/admin.sh): no actor, it runs on the Mac itself ──
  /** create: the first portal user must be an owner. */
  async createFromTerminal(input: { username: string; role: PortalRole; password: string }): Promise<PortalUser> {
    if ((await this.d.store.countUsers()) === 0 && input.role !== "owner") throw new PortalError(400, "The first portal user must be an owner");
    return publicUser(await this.addUser(input, false));
  }

  async resetFromTerminal(username: string, password: string) {
    const user = await this.d.store.findUserByName(parse(PortalUsernameSchema, username));
    if (!user) throw new PortalError(404, `No portal user called ${username}`);
    await this.d.store.setPassword(user.id, await this.d.hasher.hash(parse(PortalPasswordSchema, password)), false);
    await this.d.store.deleteSessionsOf(user.id);
  }

  async listFromTerminal(): Promise<PortalUser[]> {
    return (await this.d.store.listUsers()).map(publicUser);
  }

  // ── helpers ──
  private async addUser(input: { username: string; role: PortalRole; password: string }, temporary: boolean) {
    const username = parse(PortalUsernameSchema, input.username);
    if (await this.d.store.findUserByName(username)) throw new PortalError(409, `There is already a portal user called ${username}`);
    const user: PortalUserRecord = {
      id: this.d.ids.newId(),
      username,
      passwordHash: await this.d.hasher.hash(parse(PortalPasswordSchema, input.password)),
      role: input.role,
      mustChangePassword: temporary,
      createdAt: this.d.clock.nowMs(),
    };
    await this.d.store.insertUser(user);
    return user;
  }

  private async actorOf(user: PortalUserRecord): Promise<Actor> {
    if (user.role === "owner") return { user, permissions: new Set(PORTAL_PERMISSIONS) };
    const roles = await this.d.store.rolePermissions();
    return { user, permissions: new Set(roles[user.role]) };
  }

  private async target(userId: string) {
    const t = await this.d.store.findUser(userId);
    if (!t) throw new PortalError(404, "No such portal user");
    return t;
  }

  /** A temporary password must be replaced before anything else. */
  private ready(a: Actor) {
    if (a.user.mustChangePassword) throw new PortalError(403, "Pick a new password first");
  }

  private need(a: Actor, p: PortalPermission) {
    this.ready(a);
    if (!a.permissions.has(p)) throw new PortalError(403, `Your role (${a.user.role}) may not do this`);
  }

  private ownerOnly(a: Actor, message: string) {
    if (a.user.role !== "owner") throw new PortalError(403, message);
  }
}

const publicUser = (u: PortalUserRecord): PortalUser => ({
  id: u.id,
  username: u.username,
  role: u.role,
  mustChangePassword: u.mustChangePassword,
  createdAt: u.createdAt,
});

function parse<T>(schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: { message: string }[] } } }, v: unknown): T {
  const r = schema.safeParse(v);
  if (!r.success) throw new PortalError(400, r.error.issues[0]?.message ?? "invalid");
  return r.data;
}
