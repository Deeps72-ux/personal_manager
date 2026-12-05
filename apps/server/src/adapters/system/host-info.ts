/** Facts about the Mac for the server portal: app version, Tailscale name, database size. */
import { execFile } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";

/** The release's VERSION file ("<commit> built <time>"): its commit, or "dev". */
export function readVersion(path: string): string {
  try {
    return readFileSync(path, "utf8").trim().split(/\s+/)[0] || "dev";
  } catch {
    return "dev";
  }
}

/** Database file plus its write-ahead log, in bytes. */
export function databaseBytes(dbPath: string): number {
  if (dbPath === ":memory:") return 0;
  let n = 0;
  for (const f of [dbPath, `${dbPath}-wal`]) if (existsSync(f)) n += statSync(f).size;
  return n;
}

const TAILSCALE = ["tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/opt/homebrew/bin/tailscale", "/usr/local/bin/tailscale"];
const CACHE_MS = 60_000;

/** This Mac's name on the tailnet (e.g. mac.tailnet.ts.net), or null. Asked at most once a minute. */
export class TailscaleName {
  private cached: { at: number; name: string | null } | null = null;

  async get(now: number): Promise<string | null> {
    if (this.cached && now - this.cached.at < CACHE_MS) return this.cached.name;
    let name: string | null = null;
    for (const bin of TAILSCALE) {
      name = await new Promise<string | null>((resolve) => {
        execFile(bin, ["status", "--json"], { timeout: 3000 }, (err, stdout) => {
          if (err) return resolve(null);
          try {
            const dns = (JSON.parse(stdout) as { Self?: { DNSName?: string } }).Self?.DNSName;
            resolve(dns ? dns.replace(/\.$/, "") : null);
          } catch {
            resolve(null);
          }
        });
      });
      if (name) break;
    }
    this.cached = { at: now, name };
    return name;
  }
}
