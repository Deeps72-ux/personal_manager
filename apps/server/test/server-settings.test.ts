/** SERVER SETTINGS changed live (server portal): settings.env, re-read without a restart. */
import { mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseEnv, ServerSettings, setEnv } from "../src/adapters/config/server-settings.ts";
import { testContainer } from "./helpers.ts";

const STARTUP = { allowSignUp: true, ollamaModel: "qwen2.5vl:3b", backupKeep: 30 };
const file = () => join(mkdtempSync(join(tmpdir(), "pm-settings-")), "settings.env");

describe("settings.env helpers", () => {
  it("parses shell-style lines and replaces values keeping everything else", () => {
    const text = '# Written by install.sh\nPM_PORT=7810\nPM_BACKUP_MIRROR_DIR="/Volumes/My Disk"\nPM_ALLOW_SIGNUP=true\n';
    expect(parseEnv(text)).toEqual({ PM_PORT: "7810", PM_BACKUP_MIRROR_DIR: "/Volumes/My Disk", PM_ALLOW_SIGNUP: "true" });
    expect(setEnv(text, { PM_ALLOW_SIGNUP: "false", PM_OLLAMA_MODEL: "llava:7b" })).toBe(
      '# Written by install.sh\nPM_PORT=7810\nPM_BACKUP_MIRROR_DIR="/Volumes/My Disk"\nPM_ALLOW_SIGNUP=false\nPM_OLLAMA_MODEL=llava:7b\n',
    );
  });
});

describe("ServerSettings", () => {
  it("reads the file live; keys it lacks (or leaves empty) fall back to the startup values", () => {
    const path = file();
    writeFileSync(path, 'PM_PORT=7810\nPM_ALLOW_SIGNUP=false\nPM_OLLAMA_MODEL=""\n');
    const s = new ServerSettings({ path, startup: STARTUP });
    expect(s.get()).toEqual({ allowSignUp: false, ollamaModel: "qwen2.5vl:3b", backupKeep: 30 });
    writeFileSync(path, "PM_ALLOW_SIGNUP=true\nPM_BACKUP_KEEP=7\n");
    const later = new Date(Date.now() + 2000);
    utimesSync(path, later, later);
    expect(s.get()).toEqual({ allowSignUp: true, ollamaModel: "qwen2.5vl:3b", backupKeep: 7 });
  });

  it("saves into the file, keeping the deploy scripts' other lines; refuses bad values", () => {
    const path = file();
    writeFileSync(path, "# Written by install.sh\nPM_PORT=7810\nPM_ALLOW_SIGNUP=true\n");
    const s = new ServerSettings({ path, startup: STARTUP });
    s.save({ allowSignUp: false, backupKeep: 12 });
    expect(readFileSync(path, "utf8")).toBe(
      "# Written by install.sh\nPM_PORT=7810\nPM_ALLOW_SIGNUP=false\nPM_OLLAMA_MODEL=qwen2.5vl:3b\nPM_BACKUP_KEEP=12\n",
    );
    expect(() => s.save({ backupKeep: 0 })).toThrow();
    expect(() => s.save({ ollamaModel: "rm -rf /" })).toThrow();
  });

  it("without a file, changes live in memory", () => {
    const s = new ServerSettings({ path: null, startup: STARTUP });
    expect(s.save({ allowSignUp: false }).allowSignUp).toBe(false);
    expect(s.get().allowSignUp).toBe(false);
  });

  it("closing sign-up applies to the very next sign-up, with no restart", async () => {
    const c = testContainer();
    await c.useCases.signUp.execute({ username: "first", password: "password123" });
    c.settings.save({ allowSignUp: false });
    await expect(c.useCases.signUp.execute({ username: "second", password: "password123" })).rejects.toThrow();
    c.settings.save({ allowSignUp: true });
    await c.useCases.signUp.execute({ username: "third", password: "password123" });
  });
});
