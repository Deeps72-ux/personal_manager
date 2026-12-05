/**
 * DEVICES: remembers, per login session, what the device is and how its
 * syncing goes (for the server portal), and which devices are connected
 * right now (an open live-sync stream).
 *
 * Writes are kept small: "last seen" is written at most once a minute per
 * device (unless its browser or app version changed); syncs and errors are
 * written when they happen. Nothing here can fail a request: a failed write
 * is only logged.
 */
import type { UnitOfWork } from "../../ports/unit-of-work.ts";
import type { DeviceActivity } from "../../ports/repositories.ts";
import type { Clock, TokenService } from "../../ports/services.ts";
import type { OnlineDevices } from "../../ports/portal.ts";

const SEEN_EVERY_MS = 60_000;
const ERROR_MAX = 300;

export interface DeviceHello {
  userAgent: string | null;
  appVersion: string | null;
}

export class DeviceTracker implements OnlineDevices {
  private readonly deps: { uow: UnitOfWork; tokens: TokenService; clock: Clock; log?: (msg: string, err: unknown) => void };
  /** Per session (token hash): what was last written, to skip repeats. */
  private readonly seen = new Map<string, { at: number; userAgent: string | null; appVersion: string | null }>();
  /** Per session: how to cut each of its open live-sync streams. */
  private readonly streams = new Map<string, Set<() => void>>();

  constructor(deps: { uow: UnitOfWork; tokens: TokenService; clock: Clock; log?: (msg: string, err: unknown) => void }) {
    this.deps = deps;
  }

  /** Any authenticated request. */
  seenRequest(token: string, hello: DeviceHello): void {
    const key = this.deps.tokens.hash(token);
    const now = this.deps.clock.nowMs();
    const last = this.seen.get(key);
    const same = last && last.userAgent === hello.userAgent && last.appVersion === hello.appVersion;
    if (same && now - last.at < SEEN_EVERY_MS) return;
    this.seen.set(key, { at: now, ...hello });
    const patch: Partial<DeviceActivity> = { lastSeenAt: now };
    if (hello.userAgent !== null) patch.userAgent = hello.userAgent;
    if (hello.appVersion !== null) patch.appVersion = hello.appVersion;
    this.write(key, patch);
  }

  /** A successful push (`pushed` changes) or pull (`pulled` changes): clears the last error. */
  synced(token: string, counts: { pushed?: number; pulled?: number }): void {
    const now = this.deps.clock.nowMs();
    const patch: Partial<DeviceActivity> = { lastSyncAt: now, lastSeenAt: now, lastError: null, lastErrorAt: null };
    if (counts.pushed !== undefined) patch.lastPushed = counts.pushed;
    if (counts.pulled !== undefined) patch.lastPulled = counts.pulled;
    this.write(this.deps.tokens.hash(token), patch);
  }

  /** A request that failed on the server's side or was refused as invalid. */
  failed(token: string, message: string): void {
    this.write(this.deps.tokens.hash(token), { lastError: message.slice(0, ERROR_MAX), lastErrorAt: this.deps.clock.nowMs() });
  }

  /** A live-sync stream opened; `cut` closes it. Returns: call when it closes. */
  connected(token: string, cut: () => void): () => void {
    const key = this.deps.tokens.hash(token);
    let set = this.streams.get(key);
    if (!set) this.streams.set(key, (set = new Set()));
    set.add(cut);
    return () => {
      set.delete(cut);
      if (set.size === 0) this.streams.delete(key);
    };
  }

  /** Token hashes with an open live-sync stream right now. */
  onlineSessions(): Set<string> {
    return new Set(this.streams.keys());
  }

  /** The session was ended (signed out from the portal): close its streams now. */
  disconnect(tokenHash: string): void {
    for (const cut of [...(this.streams.get(tokenHash) ?? [])]) cut();
    this.streams.delete(tokenHash);
    this.seen.delete(tokenHash);
  }

  private write(tokenHash: string, patch: Partial<DeviceActivity>) {
    this.deps.uow
      .run((r) => r.sessions.recordDevice(tokenHash, patch))
      .catch((err: unknown) => (this.deps.log ?? ((m, e) => console.error(m, e)))("device tracking failed:", err));
  }
}
