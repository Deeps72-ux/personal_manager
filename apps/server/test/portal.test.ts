/** SERVER PORTAL: portal users, roles, guards and what the overview shows. */
import { describe, expect, it } from "vitest";
import { testContainer } from "./helpers.ts";

type C = ReturnType<typeof testContainer>;
const PW = "long-password-1";
const HOST = { host: "127.0.0.1:7999" };

/** A tiny browser: keeps the portal cookie and sends the guard headers. */
function browser(c: C) {
  let cookie = "";
  const call = async (method: string, path: string, body?: unknown, extra: Record<string, string> = {}) => {
    const res = await c.adminApp.request(path, {
      method,
      headers: {
        ...HOST,
        ...(cookie ? { cookie } : {}),
        ...(method !== "GET" ? { "x-pm-portal": "1" } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...extra,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0]!;
    return res;
  };
  return { call, login: (username: string, password = PW) => call("POST", "/api/login", { username, password }) };
}

async function withOwner(c: C) {
  await c.portal.createFromTerminal({ username: "boss", role: "owner", password: PW });
  const b = browser(c);
  expect((await b.login("boss")).status).toBe(200);
  return b;
}

describe("portal: terminal and sign-in", () => {
  it("the first portal user must be an owner; usernames are unique", async () => {
    const c = testContainer();
    await expect(c.portal.createFromTerminal({ username: "amy", role: "viewer", password: PW })).rejects.toThrow(/first portal user must be an owner/);
    await c.portal.createFromTerminal({ username: "Amy", role: "owner", password: PW });
    await expect(c.portal.createFromTerminal({ username: "amy", role: "admin", password: PW })).rejects.toThrow(/already/);
    expect((await c.portal.listFromTerminal()).map((u) => u.username)).toEqual(["amy"]);
  });

  it("wrong passwords fail; a session ends after 30 idle minutes", async () => {
    const c = testContainer();
    await c.portal.createFromTerminal({ username: "boss", role: "owner", password: PW });
    expect((await browser(c).login("boss", "nope-nope-nope")).status).toBe(401);
    const b = browser(c);
    const res = await b.login("boss");
    expect(res.headers.get("set-cookie")).toMatch(/HttpOnly/i);
    expect(res.headers.get("set-cookie")).toMatch(/SameSite=Strict/i);
    c.clock.now += 29 * 60_000;
    expect((await b.call("GET", "/api/me")).status).toBe(200); // use slides the timeout
    c.clock.now += 31 * 60_000;
    expect((await b.call("GET", "/api/me")).status).toBe(401);
  });

  it("refuses other host names, and changes without the portal header", async () => {
    const c = testContainer();
    const b = await withOwner(c);
    expect((await b.call("GET", "/api/me", undefined, { host: "evil.example" })).status).toBe(403);
    const res = await c.adminApp.request("/api/logout", { method: "POST", headers: HOST });
    expect(res.status).toBe(403);
    expect((await b.call("GET", "/api/me")).status).toBe(200);
  });

  it("a reset password signs the user out everywhere", async () => {
    const c = testContainer();
    const b = await withOwner(c);
    await c.portal.resetFromTerminal("boss", "another-password");
    expect((await b.call("GET", "/api/me")).status).toBe(401);
    expect((await browser(c).login("boss", "another-password")).status).toBe(200);
  });
});

describe("portal: users and roles", () => {
  it("a new user gets a temporary password and must change it before anything else", async () => {
    const c = testContainer();
    const owner = await withOwner(c);
    expect((await owner.call("POST", "/api/users", { username: "val", role: "viewer", password: "temporary-pw" })).status).toBe(201);
    const val = browser(c);
    expect(await (await val.login("val", "temporary-pw")).json()).toMatchObject({ mustChangePassword: true, permissions: [] });
    expect((await val.call("GET", "/api/overview")).status).toBe(403);
    const changed = await val.call("POST", "/api/password", { current: "temporary-pw", next: "my-own-password" });
    expect(await changed.json()).toMatchObject({ mustChangePassword: false });
    expect((await val.call("GET", "/api/overview")).status).toBe(200);
  });

  it("viewers look only; owners set what a role may do", async () => {
    const c = testContainer();
    const owner = await withOwner(c);
    await c.portal.createFromTerminal({ username: "val", role: "viewer", password: PW });
    const val = browser(c);
    await val.login("val");
    const t = { deviation: { thresholdPercent: 20 }, focus: { thresholdCount: 3, windowMinutes: 60 } };
    expect((await val.call("PUT", "/api/config", t)).status).toBe(403);
    expect((await val.call("PUT", "/api/roles/viewer", { permissions: ["thresholds"] })).status).toBe(403);

    expect((await owner.call("PUT", "/api/roles/viewer", { permissions: ["thresholds"] })).status).toBe(204);
    expect((await val.call("PUT", "/api/config", t)).status).toBe(200);
    expect(c.appConfig.get().deviation.thresholdPercent).toBe(20);
    expect((await owner.call("PUT", "/api/roles/owner", { permissions: [] })).status).toBe(400);
  });

  it("admins can't manage users by default, or touch owners", async () => {
    const c = testContainer();
    const owner = await withOwner(c);
    await c.portal.createFromTerminal({ username: "adam", role: "admin", password: PW });
    const adam = browser(c);
    await adam.login("adam");
    expect((await adam.call("GET", "/api/users")).status).toBe(403);
    await owner.call("PUT", "/api/roles/admin", { permissions: ["users"] });
    expect((await adam.call("GET", "/api/users")).status).toBe(200);
    expect((await adam.call("POST", "/api/users", { username: "o2", role: "owner", password: PW })).status).toBe(403);
  });

  it("keeps the last owner, and nobody removes themselves", async () => {
    const c = testContainer();
    const owner = await withOwner(c);
    const { users } = (await (await owner.call("GET", "/api/users")).json()) as { users: { id: string }[] };
    const me = users[0]!.id;
    expect((await owner.call("DELETE", `/api/users/${me}`)).status).toBe(409);
    expect((await owner.call("PUT", `/api/users/${me}/role`, { role: "admin" })).status).toBe(409);
  });
});

describe("portal: overview, settings and devices", () => {
  it("shows devices and account counts, and signs a device out", async () => {
    const c = testContainer();
    const owner = await withOwner(c);
    const { token } = await c.useCases.signUp.execute({ username: "phoneuser", password: "password123" });
    const overview = (await (await owner.call("GET", "/api/overview")).json()) as {
      devices: { id: string; username: string; online: boolean }[];
      accounts: { username: string; devices: number; tasks: number }[];
      config: { deviation: { thresholdPercent: number } };
    };
    expect(overview.devices).toEqual([expect.objectContaining({ username: "phoneuser", online: false })]);
    expect(overview.accounts).toEqual([expect.objectContaining({ username: "phoneuser", devices: 1, tasks: 0 })]);
    expect(overview.config.deviation.thresholdPercent).toBe(15);

    expect((await owner.call("PUT", `/api/devices/${overview.devices[0]!.id}/nickname`, { nickname: "My phone" })).status).toBe(204);
    expect((await owner.call("POST", `/api/devices/${overview.devices[0]!.id}/sign-out`)).status).toBe(204);
    expect((await c.app.request("/api/me", { headers: { authorization: `Bearer ${token}` } })).status).toBe(401);
  });

  it("changes sign-up live (no restart)", async () => {
    const c = testContainer();
    const owner = await withOwner(c);
    expect((await owner.call("PUT", "/api/settings", { allowSignUp: false })).status).toBe(200);
    await expect(c.useCases.signUp.execute({ username: "late", password: "password123" })).rejects.toThrow();
    expect((await owner.call("PUT", "/api/backups/keep", { backupKeep: 0 })).status).toBe(400);
    expect(await (await owner.call("PUT", "/api/backups/keep", { backupKeep: 7 })).json()).toMatchObject({ backupKeep: 7 });
  });
});
