import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { SYNC_LIMITS } from "@pm/shared";

const bool = z.enum(["true", "false"]).transform((v) => v === "true");

const EnvSchema = z.object({
  HOST: z.string().default("127.0.0.1"), // localhost only: Tailscale serve forwards to it
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  DATA_DIR: z.string().default("./data"),
  ALLOW_SIGNUP: bool.default(true),
  SESSION_TTL_DAYS: z.coerce.number().int().min(1).default(90),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(10),
  AUTH_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1).default(60_000),
  SSE_HEARTBEAT_MS: z.coerce.number().int().min(10).default(25_000),
  CLEANUP_INTERVAL_MS: z.coerce.number().int().min(1000).default(6 * 60 * 60 * 1000),
  WEB_DIR: z.string().optional(), // built PWA to serve at "/" (production)
  ACCESS_LOG: bool.default(false),
  // PHOTO READER: Ollama on this same machine (nothing leaves it).
  OLLAMA_URL: z.string().url().default("http://127.0.0.1:11434"),
  OLLAMA_MODEL: z.string().min(1).default("qwen2.5vl:3b"),
  OLLAMA_TIMEOUT_MS: z.coerce.number().int().min(1000).default(5 * 60 * 1000),
  // Settings the server portal can change live (the deploy scripts' settings.env).
  SETTINGS_FILE: z.string().optional(),
  BACKUP_KEEP: z.coerce.number().int().min(1).default(30),
  BACKUP_DIR: z.string().optional(),
  // SERVER PORTAL: its own local port (Tailscale does not forward it). Unset: no portal.
  ADMIN_PORT: z.coerce.number().int().min(0).max(65535).optional(),
  ADMIN_WEB_DIR: z.string().optional(), // built portal pages (apps/web/dist-admin)
  ADMIN_IDLE_MINUTES: z.coerce.number().int().min(1).default(30),
});

export interface Config {
  host: string;
  port: number;
  dbPath: string;
  allowSignUp: boolean;
  sessionTtlDays: number;
  authRateLimit: { max: number; windowMs: number };
  sseHeartbeatMs: number;
  cleanupIntervalMs: number;
  changeLogRetentionDays: number;
  pullPageSize: number;
  maxBodyBytes: number;
  webDir: string | null;
  accessLog: boolean;
  ollama: { url: string; model: string; timeoutMs: number };
  /** The APP CONFIG file (thresholds sent to every device), and the shipped defaults it starts from. */
  appConfigPath: string;
  appConfigDefaultsPath: string;
  /** settings.env: sign-up, photo model and backups to keep, re-read live (null: memory only). */
  settingsFile: string | null;
  backupKeep: number;
  /** SERVER PORTAL (Mac only): port (null: off), pages, idle sign-out, and what it shows. */
  admin: { port: number | null; webDir: string | null; idleMs: number };
  backupDir: string | null;
  /** The backup job the portal's "Back up now" runs. */
  backupScript: string;
  /** The release's VERSION file. */
  versionFile: string;
}

/** backup.mjs sits next to server.mjs in a release; in development it is deploy/backup.mjs. */
function backupScript(): string {
  const release = join(import.meta.dirname, "backup.mjs");
  return existsSync(release) ? release : resolve(import.meta.dirname, "../../../deploy/backup.mjs");
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const e = EnvSchema.parse(env);
  return {
    host: e.HOST,
    port: e.PORT,
    dbPath: resolve(e.DATA_DIR, "personal-manager.db"),
    allowSignUp: e.ALLOW_SIGNUP,
    sessionTtlDays: e.SESSION_TTL_DAYS,
    authRateLimit: { max: e.AUTH_RATE_LIMIT_MAX, windowMs: e.AUTH_RATE_LIMIT_WINDOW_MS },
    sseHeartbeatMs: e.SSE_HEARTBEAT_MS,
    cleanupIntervalMs: e.CLEANUP_INTERVAL_MS,
    changeLogRetentionDays: SYNC_LIMITS.changeLogRetentionDays,
    pullPageSize: SYNC_LIMITS.maxPullChanges,
    maxBodyBytes: 4 * 1024 * 1024,
    webDir: e.WEB_DIR ? resolve(e.WEB_DIR) : null,
    accessLog: e.ACCESS_LOG,
    ollama: { url: e.OLLAMA_URL, model: e.OLLAMA_MODEL, timeoutMs: e.OLLAMA_TIMEOUT_MS },
    appConfigPath: resolve(e.DATA_DIR, "app-config.json"),
    // Next to this file in development, next to server.mjs in a release (same trick as migrations).
    appConfigDefaultsPath: join(import.meta.dirname, "app-config.default.json"),
    settingsFile: e.SETTINGS_FILE ? resolve(e.SETTINGS_FILE) : null,
    backupKeep: e.BACKUP_KEEP,
    admin: {
      port: e.ADMIN_PORT ?? null,
      webDir: e.ADMIN_WEB_DIR ? resolve(e.ADMIN_WEB_DIR) : null,
      idleMs: e.ADMIN_IDLE_MINUTES * 60_000,
    },
    backupDir: e.BACKUP_DIR ? resolve(e.BACKUP_DIR) : null,
    backupScript: backupScript(),
    versionFile: join(import.meta.dirname, "VERSION"),
  };
}
