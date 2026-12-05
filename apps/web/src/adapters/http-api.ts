import {
  AppConfigSchema,
  AuthResponseSchema,
  ErrorResponseSchema,
  PhotoReadResponseSchema,
  PullResponseSchema,
  PushResponseSchema,
  type Change,
  type Credentials,
} from "@pm/shared";
import type { z } from "zod";
import { AuthExpiredError, NetworkError, RemoteError } from "../core/errors.ts";
import type { AppConfigApi } from "../core/app-config.ts";
import type { PhotoReaderApi, RemoteApi } from "../core/ports.ts";

/** Reading one photo on a small Mac can take minutes (and others may be ahead of it). */
const PHOTO_TIMEOUT_MS = 10 * 60 * 1000;

export interface HttpApiOptions {
  /** "" in the browser (same origin); a full URL in tests. */
  baseUrl: string;
  getToken: () => string | null;
  /** Sent with every request so the server portal can tell which version each device runs. */
  appVersion?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

/** RemoteApi over HTTP + JSON. Every response is validated against the shared schemas. */
export class HttpRemoteApi implements RemoteApi, PhotoReaderApi, AppConfigApi {
  private readonly opts: HttpApiOptions;
  constructor(opts: HttpApiOptions) {
    this.opts = opts;
  }

  signUp(c: Credentials) {
    return this.call("POST", "/api/auth/signup", AuthResponseSchema, c, false);
  }
  signIn(c: Credentials) {
    return this.call("POST", "/api/auth/signin", AuthResponseSchema, c, false);
  }
  async signOut() {
    await this.call("POST", "/api/auth/signout", null, undefined, true);
  }
  push(changes: readonly Change[]) {
    return this.call("POST", "/api/sync/push", PushResponseSchema, { changes }, true);
  }
  pull(cursor: number) {
    return this.call("GET", `/api/sync/pull?cursor=${cursor}`, PullResponseSchema, undefined, true);
  }
  /** The thresholds the server's app-config.json sets. */
  getConfig() {
    return this.call("GET", "/api/config", AppConfigSchema, undefined, true);
  }
  async readPhoto(image: string) {
    return (await this.call("POST", "/api/photos/read", PhotoReadResponseSchema, { image }, true, PHOTO_TIMEOUT_MS)).cards;
  }

  private async call<T>(
    method: string,
    path: string,
    schema: z.ZodType<T> | null,
    body: unknown,
    authed: boolean,
    timeoutMs = this.opts.timeoutMs ?? 8_000,
  ): Promise<T> {
    const headers: Record<string, string> = {};
    if (this.opts.appVersion) headers["x-pm-version"] = this.opts.appVersion;
    if (body !== undefined) headers["content-type"] = "application/json";
    if (authed) {
      const token = this.opts.getToken();
      if (!token) throw new AuthExpiredError();
      headers.authorization = `Bearer ${token}`;
    }

    let res: Response;
    try {
      res = await (this.opts.fetch ?? fetch)(`${this.opts.baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? null : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new NetworkError(err instanceof Error ? err.message : "network error");
    }

    const text = await res.text();
    const json = text ? safeJson(text) : null;
    if (!res.ok) {
      const parsed = ErrorResponseSchema.safeParse(json);
      if (res.status === 401 && authed) throw new AuthExpiredError();
      // A proxy error page (e.g. 502 while the Mac sleeps) counts as offline.
      if (!parsed.success) throw new NetworkError(`HTTP ${res.status}`);
      throw new RemoteError(parsed.data.error, parsed.data.message, res.status);
    }
    return (schema ? schema.parse(json) : undefined) as T;
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
