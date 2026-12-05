/**
 * BACKUPS for the server portal: list the backup files, and run the backup
 * job (backup.mjs, the same script launchd runs daily) right now.
 */
import { execFile } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { PortalBackup } from "@pm/shared";
import type { BackupService } from "../../ports/portal.ts";

const NAME = /^personal-manager-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.db$/;

export class Backups implements BackupService {
  private readonly opts: { dir: string | null; script: string; env: () => Record<string, string> };

  constructor(opts: { dir: string | null; script: string; env: () => Record<string, string> }) {
    this.opts = opts;
  }

  get dir(): string | null {
    return this.opts.dir;
  }

  /** Newest first. */
  list(): PortalBackup[] {
    const dir = this.opts.dir;
    if (!dir || !existsSync(dir)) return [];
    return readdirSync(dir)
      .map((name) => ({ name, m: NAME.exec(name) }))
      .filter((x): x is { name: string; m: RegExpExecArray } => x.m !== null)
      .map(({ name, m }) => ({
        name,
        bytes: statSync(join(dir, name)).size,
        at: Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!),
      }))
      .sort((a, b) => b.at - a.at);
  }

  /** Run the backup job now; resolves with its output line. */
  runNow(): Promise<string> {
    const { dir, script } = this.opts;
    if (!dir) return Promise.reject(new Error("no backup folder configured (BACKUP_DIR)"));
    if (!existsSync(script)) return Promise.reject(new Error(`backup job not found: ${script}`));
    return new Promise((resolve, reject) => {
      execFile(process.execPath, [script], { env: { ...process.env, ...this.opts.env() }, timeout: 120_000 }, (err, stdout, stderr) => {
        if (err) reject(new Error((stderr || err.message).trim()));
        else resolve(stdout.trim());
      });
    });
  }
}
