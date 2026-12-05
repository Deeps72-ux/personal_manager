/**
 * SERVER SETTINGS that can change while the server runs (from the server
 * portal): sign-up on/off, the photo reader's model, how many backups to
 * keep. The file is the deploy scripts' settings.env (KEY=value lines), so
 * install.sh, the backup job and the portal all share one source. It is
 * re-read whenever it changes; keys it doesn't set fall back to the values
 * the server started with (its environment).
 *
 * Without a file (development, tests) changes live in memory only.
 */
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { z } from "zod";
import type { LiveSettings, LiveSettingsSource } from "../../ports/portal.ts";

export const LiveSettingsSchema = z.strictObject({
  allowSignUp: z.boolean(),
  ollamaModel: z.string().trim().min(1).max(200).regex(/^[\w.:/-]+$/, "letters, digits and . : / - _ only"),
  backupKeep: z.int().min(1).max(1000),
}) satisfies z.ZodType<LiveSettings>; // the port's shape (ports/portal.ts)

/** settings.env keys for each setting. */
const KEYS = { allowSignUp: "PM_ALLOW_SIGNUP", ollamaModel: "PM_OLLAMA_MODEL", backupKeep: "PM_BACKUP_KEEP" } as const;

export class ServerSettings implements LiveSettingsSource {
  private readonly path: string | null;
  private readonly startup: LiveSettings;
  private memory: LiveSettings;
  private cached: { mtimeMs: number; values: LiveSettings } | null = null;

  constructor(opts: { path: string | null; startup: LiveSettings }) {
    this.path = opts.path;
    this.startup = opts.startup;
    this.memory = opts.startup;
  }

  /** Where changes are saved (null: memory only). */
  get file(): string | null {
    return this.path;
  }

  get(): LiveSettings {
    if (!this.path || !existsSync(this.path)) return this.memory;
    const mtimeMs = statSync(this.path).mtimeMs;
    if (this.cached?.mtimeMs === mtimeMs) return this.cached.values;
    const env = parseEnv(readFileSync(this.path, "utf8"));
    const pick = <T>(raw: string | undefined, parse: (s: string) => T | undefined, fallback: T): T => {
      const v = raw === undefined || raw === "" ? undefined : parse(raw);
      return v === undefined ? fallback : v;
    };
    const values: LiveSettings = {
      allowSignUp: pick(env[KEYS.allowSignUp], (s) => (s === "true" ? true : s === "false" ? false : undefined), this.startup.allowSignUp),
      ollamaModel: pick(env[KEYS.ollamaModel], (s) => s, this.startup.ollamaModel),
      backupKeep: pick(env[KEYS.backupKeep], (s) => (/^\d+$/.test(s) && Number(s) >= 1 ? Number(s) : undefined), this.startup.backupKeep),
    };
    this.cached = { mtimeMs, values };
    return values;
  }

  /** Validate and save the settings given (others keep their value). */
  save(patch: Partial<LiveSettings>): LiveSettings {
    const next = LiveSettingsSchema.parse({ ...this.get(), ...patch });
    if (!this.path) {
      this.memory = next;
      return next;
    }
    const text = existsSync(this.path) ? readFileSync(this.path, "utf8") : "";
    const updated = setEnv(text, {
      [KEYS.allowSignUp]: String(next.allowSignUp),
      [KEYS.ollamaModel]: next.ollamaModel,
      [KEYS.backupKeep]: String(next.backupKeep),
    });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, updated, { mode: 0o600 });
    renameSync(tmp, this.path);
    this.cached = { mtimeMs: statSync(this.path).mtimeMs, values: next };
    return next;
  }
}

/** KEY=value lines (shell style: optional quotes, # comments). */
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const m = /^\s*([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2]!.trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]!] = v;
  }
  return out;
}

/** Replace (or append) KEY=value lines, keeping every other line as it was. */
export function setEnv(text: string, values: Record<string, string>): string {
  const left = new Map(Object.entries(values));
  const lines = text.split("\n").map((line) => {
    const m = /^\s*([A-Z_][A-Z0-9_]*)=/.exec(line);
    if (!m || !left.has(m[1]!)) return line;
    const v = left.get(m[1]!)!;
    left.delete(m[1]!);
    return `${m[1]}=${quote(v)}`;
  });
  while (lines.length > 0 && lines.at(-1) === "") lines.pop();
  for (const [k, v] of left) lines.push(`${k}=${quote(v)}`);
  return `${lines.join("\n")}\n`;
}

const quote = (v: string) => (/^[\w.:/-]*$/.test(v) ? v : `"${v.replace(/(["\\$`])/g, "\\$1")}"`);
