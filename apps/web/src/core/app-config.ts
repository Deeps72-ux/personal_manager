/**
 * The APP CONFIG (thresholds) as this device knows it. The server owns it
 * (app-config.json); the device fetches it on start and after each sync and
 * keeps the last copy, so it works offline. Nothing here has a built-in
 * value: until the first copy arrives, `current` is null and screens that
 * need a threshold say so instead of guessing.
 */
import { AppConfigSchema, type AppConfig } from "@pm/shared";

export interface AppConfigApi {
  getConfig(): Promise<AppConfig>;
}

/** Where the last copy is kept on this device. */
export interface AppConfigCache {
  read(): string | null;
  write(json: string): void;
}

export class AppConfigStore {
  private readonly api: AppConfigApi;
  private readonly cache: AppConfigCache | null;
  private config: AppConfig | null;
  private readonly listeners = new Set<(c: AppConfig | null) => void>();
  private inFlight: Promise<void> | null = null;

  constructor(deps: { api: AppConfigApi; cache?: AppConfigCache | null; initial?: AppConfig | null }) {
    this.api = deps.api;
    this.cache = deps.cache ?? null;
    this.config = deps.initial ?? readCache(this.cache);
  }

  get current(): AppConfig | null {
    return this.config;
  }

  subscribe(listener: (c: AppConfig | null) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Fetch the server's copy; offline or signed out: keep what we have. */
  refresh(): Promise<void> {
    this.inFlight ??= this.api
      .getConfig()
      .then((next) => this.set(next))
      .catch(() => undefined)
      .finally(() => (this.inFlight = null));
    return this.inFlight;
  }

  private set(next: AppConfig) {
    const json = JSON.stringify(next);
    if (this.config && JSON.stringify(this.config) === json) return;
    this.config = next;
    try {
      this.cache?.write(json);
    } catch {
      // private mode: fine, just not kept
    }
    for (const l of this.listeners) l(next);
  }
}

function readCache(cache: AppConfigCache | null): AppConfig | null {
  try {
    const raw = cache?.read();
    if (!raw) return null;
    const parsed = AppConfigSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Length of one focus window, in ms. */
export const focusWindowMs = (c: AppConfig): number => c.focus.windowMinutes * 60_000;
