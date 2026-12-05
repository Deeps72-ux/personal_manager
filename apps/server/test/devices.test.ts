/** DEVICES: what the server remembers about each signed-in device (for the portal). */
import { describe, expect, it } from "vitest";
import { ch, task, testContainer } from "./helpers.ts";

type Row = Record<string, unknown>;

async function signUp(c: ReturnType<typeof testContainer>) {
  const { token } = await c.useCases.signUp.execute({ username: `u${Math.random().toString(36).slice(2, 8)}`, password: "password123" });
  return token;
}

const session = (c: ReturnType<typeof testContainer>, token: string) =>
  c.db.prepare("SELECT * FROM sessions WHERE token_hash = ?").get(c.tokens.hash(token)) as Row;

/** Device-tracking writes run in the background: let them land. */
const settle = () => c0.uow.run(async () => undefined);
let c0: ReturnType<typeof testContainer>;

describe("device tracking", () => {
  it("remembers first sign-in, browser, app version and last seen", async () => {
    const c = (c0 = testContainer());
    const token = await signUp(c);
    expect(session(c, token).created_at).toBe(c.clock.now);
    const headers = { authorization: `Bearer ${token}`, "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) Chrome/140", "x-pm-version": "abc1234" };
    await c.app.request("/api/me", { headers });
    await settle();
    expect(session(c, token)).toMatchObject({ user_agent: headers["user-agent"], app_version: "abc1234", last_seen_at: c.clock.now });
  });

  it("records pushes and pulls with their counts; a failed request is remembered until the next good sync", async () => {
    const c = (c0 = testContainer());
    const token = await signUp(c);
    const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };
    const changes = [ch({ op: "createTask", task: task("A") }), ch({ op: "createTask", task: task("B") })];
    await c.app.request("/api/sync/push", { method: "POST", headers: auth, body: JSON.stringify({ changes }) });
    await settle();
    expect(session(c, token)).toMatchObject({ last_pushed: 2, last_sync_at: c.clock.now });

    await c.app.request("/api/sync/push", { method: "POST", headers: auth, body: "{ broken" });
    await settle();
    expect(String(session(c, token).last_error)).toContain("POST /api/sync/push: invalid_request");

    c.clock.now += 5000;
    await c.app.request("/api/sync/pull?cursor=0", { headers: auth });
    await settle();
    expect(session(c, token)).toMatchObject({ last_pulled: 2, last_sync_at: c.clock.now, last_error: null });
  });

  it("an open live-sync stream shows the device online; disconnect cuts it", async () => {
    const c = (c0 = testContainer());
    const token = await signUp(c);
    const res = await c.app.request("/api/sync/events", { headers: { authorization: `Bearer ${token}` } });
    const reader = res.body!.getReader();
    await reader.read(); // the first event: connected
    const key = c.tokens.hash(token);
    expect(c.devices.onlineSessions().has(key)).toBe(true);
    c.devices.disconnect(key);
    // The stream ends.
    for (let r = await reader.read(); !r.done; r = await reader.read());
    expect(c.devices.onlineSessions().has(key)).toBe(false);
  });
});
