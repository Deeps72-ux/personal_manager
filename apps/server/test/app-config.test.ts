/** The APP CONFIG file (thresholds for every device) and GET /api/config. */
import { mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AppConfigFile } from "../src/adapters/config/app-config-file.ts";
import { loadConfig } from "../src/config.ts";
import { newUser, testContainer } from "./helpers.ts";

const defaultsPath = loadConfig({}).appConfigDefaultsPath;
const SHIPPED = JSON.parse(readFileSync(defaultsPath, "utf8"));

function setup() {
  const path = join(mkdtempSync(join(tmpdir(), "pm-config-")), "app-config.json");
  const logs: string[] = [];
  return { path, logs, file: new AppConfigFile({ path, defaultsPath, log: (m) => logs.push(m) }) };
}

/** Write the file with a new mtime (fast tests can land in the same millisecond). */
function write(path: string, text: string, bump: number) {
  writeFileSync(path, text);
  const t = new Date(Date.now() + bump * 1000);
  utimesSync(path, t, t);
}

describe("AppConfigFile", () => {
  it("ships 15% deviation, count 3, 60 minutes", () => {
    expect(SHIPPED).toEqual({ deviation: { thresholdPercent: 15 }, focus: { thresholdCount: 3, windowMinutes: 60 } });
  });

  it("creates a missing file from the shipped defaults", () => {
    const { path, file } = setup();
    expect(file.get()).toEqual(SHIPPED);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(SHIPPED);
  });

  it("re-reads an edited file without a restart; a broken edit keeps the last good values (logged once)", () => {
    const { path, file, logs } = setup();
    file.get();
    write(path, JSON.stringify({ deviation: { thresholdPercent: 20 }, focus: { thresholdCount: 4, windowMinutes: 30 } }), 1);
    expect(file.get().deviation.thresholdPercent).toBe(20);
    write(path, "{ not json", 2);
    expect(file.get().deviation.thresholdPercent).toBe(20);
    expect(file.get().focus.windowMinutes).toBe(30);
    expect(logs).toHaveLength(1);
    write(path, JSON.stringify({ deviation: { thresholdPercent: 200 }, focus: { thresholdCount: 3, windowMinutes: 60 } }), 3);
    expect(file.get().deviation.thresholdPercent).toBe(20); // out of range: refused too
    expect(logs).toHaveLength(2);
  });

  it("a file that was never valid is an error (nothing to fall back to)", () => {
    const { path, file } = setup();
    writeFileSync(path, "[]");
    expect(() => file.get()).toThrow("not a valid app config");
  });

  it("save validates and writes the whole file", () => {
    const { path, file } = setup();
    const next = { deviation: { thresholdPercent: 10 }, focus: { thresholdCount: 2, windowMinutes: 45 } };
    expect(file.save(next)).toEqual(next);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(next);
    expect(file.get()).toEqual(next);
    expect(() => file.save({ ...next, focus: { thresholdCount: 0, windowMinutes: 45 } })).toThrow();
  });
});

describe("GET /api/config", () => {
  it("gives a signed-in device the thresholds; needs a sign-in", async () => {
    const c = testContainer();
    const { token } = await newUser(c);
    const res = await c.app.request("/api/config", { headers: { authorization: `Bearer ${token}` } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(SHIPPED);
    expect((await c.app.request("/api/config")).status).toBe(401);
  });
});
