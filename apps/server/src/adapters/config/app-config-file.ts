/**
 * The APP CONFIG file (thresholds for every device), read LIVE: each read
 * checks the file's modification time and re-reads it when it changed, so an
 * edit applies without a restart. A missing file is created from the shipped
 * defaults file. A broken edit is refused: the last good values stay in use
 * and the error is logged.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { AppConfigSchema, type AppConfig } from "@pm/shared";
import type { AppConfigSource } from "../../ports/services.ts";

export class AppConfigFile implements AppConfigSource {
  private readonly path: string;
  private readonly defaultsPath: string;
  private readonly log: (msg: string) => void;
  private cached: { mtimeMs: number; config: AppConfig } | null = null;

  constructor(opts: { path: string; defaultsPath: string; log?: (msg: string) => void }) {
    this.path = opts.path;
    this.defaultsPath = opts.defaultsPath;
    this.log = opts.log ?? ((m) => console.error(m));
  }

  get(): AppConfig {
    if (!existsSync(this.path)) {
      mkdirSync(dirname(this.path), { recursive: true });
      copyFileSync(this.defaultsPath, this.path);
    }
    const mtimeMs = statSync(this.path).mtimeMs;
    if (this.cached && this.cached.mtimeMs === mtimeMs) return this.cached.config;
    try {
      const config = AppConfigSchema.parse(JSON.parse(readFileSync(this.path, "utf8")));
      this.cached = { mtimeMs, config };
      return config;
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      if (!this.cached) throw new Error(`${this.path} is not a valid app config: ${why}`);
      this.log(`${this.path} is not valid, keeping the last good values: ${why}`);
      this.cached = { mtimeMs, config: this.cached.config }; // log once per edit
      return this.cached.config;
    }
  }

  /** Validate and write (atomically: a reader never sees half a file). */
  save(next: AppConfig): AppConfig {
    const config = AppConfigSchema.parse(next);
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`);
    renameSync(tmp, this.path);
    this.cached = { mtimeMs: statSync(this.path).mtimeMs, config };
    return config;
  }
}
