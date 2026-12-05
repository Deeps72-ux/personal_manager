/**
 * The SERVER PORTAL's HTTP app. It listens on its OWN port (ADMIN_PORT),
 * bound to 127.0.0.1, which Tailscale does NOT forward: so it opens only on
 * the Mac itself.
 *
 *   Mac browser ──► 127.0.0.1:ADMIN_PORT ──► this app      (portal)
 *   phone ──► tailscale :443 ──► 127.0.0.1:PM_PORT ──► app (never the portal)
 *
 * Extra guards, in case something else forwards the port one day:
 *   - the Host header must be localhost / 127.0.0.1 (stops DNS-rebinding pages);
 *   - every change needs the `x-pm-portal` header (other sites can't send it);
 *   - the sign-in cookie is HttpOnly + SameSite=Strict;
 *   - sign-in attempts are rate limited.
 */
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { secureHeaders } from "hono/secure-headers";
import { z } from "zod";
import {
  AppConfigSchema,
  PortalLoginSchema,
  PortalPermissionSchema,
  PortalRoleSchema,
  type ErrorCode,
  type ErrorResponse,
} from "@pm/shared";
import { PortalError, type Actor, type Portal } from "../../application/portal/portal.ts";
import type { RateLimiter } from "./rate-limiter.ts";
import { staticFiles } from "./static-files.ts";

export const PORTAL_COOKIE = "pm_portal";
export const PORTAL_HEADER = "x-pm-portal";

export interface AdminHttpDeps {
  portal: Portal;
  loginLimiter: RateLimiter;
  /** Built portal pages (apps/web/dist-admin); omit in development. */
  webDir?: string | null;
}

type Env = { Variables: { actor: Actor; token: string } };

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

const PasswordChange = z.strictObject({ current: z.string().min(1).max(200), next: z.string().max(200) });
const SettingsPatch = z.strictObject({ allowSignUp: z.boolean().optional(), ollamaModel: z.string().max(200).optional() });
const BackupKeep = z.strictObject({ backupKeep: z.number() });
const Nickname = z.strictObject({ nickname: z.string().max(200).nullable() });
const NewUser = z.strictObject({ username: z.string().max(100), role: PortalRoleSchema, password: z.string().max(200) });
const RoleChange = z.strictObject({ role: PortalRoleSchema });
const PasswordReset = z.strictObject({ password: z.string().max(200) });
const RolePermissions = z.strictObject({ permissions: z.array(PortalPermissionSchema).max(10) });
const EditableRole = z.enum(["admin", "viewer"]);

function fail(c: Context, status: 400 | 401 | 403 | 404 | 409 | 429 | 500, message: string) {
  const code: ErrorCode = status === 401 ? "unauthorized" : status === 429 ? "rate_limited" : status === 404 ? "not_found" : status === 500 ? "internal" : "invalid_request";
  return c.json<ErrorResponse>({ error: code, message }, status);
}

async function body<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new PortalError(400, "Body must be JSON");
  }
  const r = schema.safeParse(raw);
  if (!r.success) throw new PortalError(400, r.error.issues[0]?.message ?? "invalid request");
  return r.data;
}

export function createAdminApp(deps: AdminHttpDeps) {
  const { portal } = deps;
  const app = new Hono<Env>();

  app.onError((err, c) => {
    if (err instanceof PortalError) return fail(c, err.status, err.message);
    console.error("portal error:", err);
    return fail(c, 500, "Something went wrong on the server");
  });

  // Only requests addressed to this Mac by a local name.
  app.use("*", async (c, next) => {
    const host = (c.req.header("host") ?? "").replace(/:\d+$/, "").toLowerCase();
    if (!LOCAL_HOSTS.has(host)) return c.text("The server portal opens only on this Mac (http://127.0.0.1)", 403);
    await next();
  });
  app.use("*", secureHeaders({ crossOriginResourcePolicy: "same-origin", referrerPolicy: "no-referrer" }));
  app.use("/api/*", bodyLimit({ maxSize: 64 * 1024, onError: (c) => fail(c, 400, "Request too large") }));
  app.use("/api/*", async (c, next) => {
    c.header("cache-control", "no-store");
    if (c.req.method !== "GET" && c.req.header(PORTAL_HEADER) !== "1") return fail(c, 403, `Missing ${PORTAL_HEADER} header`);
    await next();
  });

  // ── sign-in (no session needed) ──
  app.post("/api/login", async (c) => {
    if (!deps.loginLimiter.hit("portal-login")) return fail(c, 429, "Too many sign-in attempts: wait a minute");
    const { username, password } = await body(c, PortalLoginSchema);
    const { token, me } = await portal.login(username, password);
    setCookie(c, PORTAL_COOKIE, token, { httpOnly: true, sameSite: "Strict", path: "/" });
    return c.json(me);
  });

  // Everything else needs a signed-in portal user.
  app.use("/api/*", async (c, next) => {
    const token = getCookie(c, PORTAL_COOKIE);
    const actor = await portal.authenticate(token);
    c.set("actor", actor);
    c.set("token", token!);
    await next();
  });

  app.post("/api/logout", async (c) => {
    await portal.logout(c.get("token"));
    deleteCookie(c, PORTAL_COOKIE, { path: "/" });
    return c.body(null, 204);
  });
  app.get("/api/me", async (c) => c.json(await portal.me(c.get("actor"))));
  app.post("/api/password", async (c) => {
    const { current, next } = await body(c, PasswordChange);
    await portal.changePassword(c.get("actor"), c.get("token"), current, next);
    return c.json(await portal.me(await portal.authenticate(c.get("token"))));
  });

  app.get("/api/overview", async (c) => c.json(await portal.overview(c.get("actor"))));
  app.put("/api/config", async (c) => c.json(portal.saveConfig(c.get("actor"), await body(c, AppConfigSchema))));
  app.put("/api/settings", async (c) => {
    const { allowSignUp, ollamaModel } = await body(c, SettingsPatch);
    return c.json(
      portal.saveSettings(c.get("actor"), {
        ...(allowSignUp !== undefined ? { allowSignUp } : {}),
        ...(ollamaModel !== undefined ? { ollamaModel } : {}),
      }),
    );
  });
  app.put("/api/backups/keep", async (c) => c.json(portal.saveBackupKeep(c.get("actor"), (await body(c, BackupKeep)).backupKeep)));
  app.post("/api/backups/run", async (c) => c.json({ output: await portal.runBackup(c.get("actor")) }));

  app.post("/api/devices/:id/sign-out", async (c) => {
    await portal.signOutDevice(c.get("actor"), c.req.param("id"));
    return c.body(null, 204);
  });
  app.put("/api/devices/:id/nickname", async (c) => {
    await portal.renameDevice(c.get("actor"), c.req.param("id"), (await body(c, Nickname)).nickname);
    return c.body(null, 204);
  });

  app.get("/api/users", async (c) => c.json(await portal.users(c.get("actor"))));
  app.post("/api/users", async (c) => c.json(await portal.createUser(c.get("actor"), await body(c, NewUser)), 201));
  app.put("/api/users/:id/role", async (c) => {
    await portal.setUserRole(c.get("actor"), c.req.param("id"), (await body(c, RoleChange)).role);
    return c.body(null, 204);
  });
  app.post("/api/users/:id/password", async (c) => {
    await portal.resetPassword(c.get("actor"), c.req.param("id"), (await body(c, PasswordReset)).password);
    return c.body(null, 204);
  });
  app.delete("/api/users/:id", async (c) => {
    await portal.deleteUser(c.get("actor"), c.req.param("id"));
    return c.body(null, 204);
  });
  app.put("/api/roles/:role", async (c) => {
    const role = EditableRole.safeParse(c.req.param("role"));
    if (!role.success) return fail(c, 400, "Only admin and viewer permissions can change");
    await portal.setRolePermissions(c.get("actor"), role.data, (await body(c, RolePermissions)).permissions);
    return c.body(null, 204);
  });

  app.all("/api/*", (c) => fail(c, 404, "No such portal route"));

  if (deps.webDir) app.get("*", staticFiles(deps.webDir));
  else app.get("/", (c) => c.text("Server portal pages are not built (run: npm run build:admin -w @pm/web)"));

  return app;
}
