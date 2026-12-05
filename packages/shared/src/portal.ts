/**
 * The SERVER PORTAL (Mac-only admin pages): who may use it and what they
 * see. Portal users are separate from app accounts: they can open the
 * portal, never the app.
 */
import { z } from "zod";
import { AppConfigSchema } from "./app-config.ts";

export const PortalRoleSchema = z.enum(["owner", "admin", "viewer"]);
export type PortalRole = z.infer<typeof PortalRoleSchema>;

/**
 * What a role may do beyond looking. OWNERS can do everything (fixed, so an
 * owner can never lock themselves out); the permissions of ADMIN and
 * VIEWER are set by owners.
 */
export const PortalPermissionSchema = z.enum(["thresholds", "settings", "backups", "devices", "users"]);
export type PortalPermission = z.infer<typeof PortalPermissionSchema>;
export const PORTAL_PERMISSIONS = PortalPermissionSchema.options;

export const PortalUsernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9_.-]{2,32}$/, "2–32 letters, digits, . _ -");
export const PortalPasswordSchema = z.string().min(10, "at least 10 characters").max(200);

export const PortalLoginSchema = z.strictObject({ username: PortalUsernameSchema, password: z.string().min(1).max(200) });

export const PortalMeSchema = z.strictObject({
  id: z.string(),
  username: z.string(),
  role: PortalRoleSchema,
  permissions: z.array(PortalPermissionSchema),
  /** Signed in with a temporary password: must pick a new one first. */
  mustChangePassword: z.boolean(),
});
export type PortalMe = z.infer<typeof PortalMeSchema>;

export const PortalDeviceSchema = z.strictObject({
  id: z.string(),
  username: z.string(),
  nickname: z.string().nullable(),
  userAgent: z.string().nullable(),
  appVersion: z.string().nullable(),
  online: z.boolean(),
  createdAt: z.number().nullable(),
  lastSeenAt: z.number().nullable(),
  lastSyncAt: z.number().nullable(),
  lastPushed: z.number().nullable(),
  lastPulled: z.number().nullable(),
  lastError: z.string().nullable(),
  lastErrorAt: z.number().nullable(),
  expiresAt: z.number(),
});
export type PortalDevice = z.infer<typeof PortalDeviceSchema>;

export const PortalAccountSchema = z.strictObject({
  id: z.string(),
  username: z.string(),
  devices: z.number(),
  tasks: z.number(),
  logs: z.number(),
  secondsLogged: z.number(),
  /** Rough size of the account's data in the database, in bytes. */
  approxBytes: z.number(),
  lastActiveAt: z.number().nullable(),
});
export type PortalAccount = z.infer<typeof PortalAccountSchema>;

export const PortalBackupSchema = z.strictObject({ name: z.string(), bytes: z.number(), at: z.number() });
export type PortalBackup = z.infer<typeof PortalBackupSchema>;

export const PortalSettingsSchema = z.strictObject({
  allowSignUp: z.boolean(),
  ollamaModel: z.string(),
  backupKeep: z.number(),
});
export type PortalSettings = z.infer<typeof PortalSettingsSchema>;

export const PortalStatusSchema = z.strictObject({
  version: z.string(),
  startedAt: z.number(),
  nodeVersion: z.string(),
  appPort: z.number(),
  databaseBytes: z.number(),
  tailscale: z.string().nullable(),
  settingsFile: z.string().nullable(),
  backupDir: z.string().nullable(),
});
export type PortalStatus = z.infer<typeof PortalStatusSchema>;

export const PortalOverviewSchema = z.strictObject({
  now: z.number(),
  status: PortalStatusSchema,
  devices: z.array(PortalDeviceSchema),
  accounts: z.array(PortalAccountSchema),
  config: AppConfigSchema,
  settings: PortalSettingsSchema,
  backups: z.array(PortalBackupSchema),
});
export type PortalOverview = z.infer<typeof PortalOverviewSchema>;

export const PortalUserSchema = z.strictObject({
  id: z.string(),
  username: z.string(),
  role: PortalRoleSchema,
  mustChangePassword: z.boolean(),
  createdAt: z.number(),
});
export type PortalUser = z.infer<typeof PortalUserSchema>;

export const PortalUsersSchema = z.strictObject({
  users: z.array(PortalUserSchema),
  /** What admins and viewers may do (owners: everything). */
  roles: z.strictObject({ admin: z.array(PortalPermissionSchema), viewer: z.array(PortalPermissionSchema) }),
});
export type PortalUsers = z.infer<typeof PortalUsersSchema>;
