// @vitest-environment jsdom
/** SERVER PORTAL pages, against a fake portal API. */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PortalMe, PortalOverview } from "@pm/shared";
import { PortalApp } from "../src/admin/PortalApp.tsx";
import { PortalApiError, type PortalApi } from "../src/admin/api.ts";
import { ago, deviceName } from "../src/admin/format.ts";

const NOW = Date.UTC(2026, 11, 6, 12, 0);

const owner: PortalMe = { id: "u1", username: "boss", role: "owner", permissions: ["thresholds", "settings", "backups", "devices", "users"], mustChangePassword: false };
const viewer: PortalMe = { id: "u2", username: "val", role: "viewer", permissions: [], mustChangePassword: false };

const overview = (): PortalOverview => ({
  now: NOW,
  status: { version: "b1cba5c", startedAt: NOW - 3_600_000, nodeVersion: "24.1.0", appPort: 7810, databaseBytes: 3 * 1024 * 1024, tailscale: "mac.tail.ts.net", settingsFile: "/x/settings.env", backupDir: "/x/backups" },
  devices: [
    {
      id: "dev1", username: "deepan", nickname: null, userAgent: "Mozilla/5.0 (Linux; Android 12; SM-M315F) Chrome/140 Mobile", appVersion: "old1234",
      online: true, createdAt: NOW - 86_400_000, lastSeenAt: NOW, lastSyncAt: NOW - 120_000, lastPushed: 3, lastPulled: 5, lastError: null, lastErrorAt: null, expiresAt: NOW + 1e9,
    },
    {
      id: "dev2", username: "deepan", nickname: "Work laptop", userAgent: "Mozilla/5.0 (Windows NT 10.0) Edg/140", appVersion: "b1cba5c",
      online: false, createdAt: NOW - 86_400_000, lastSeenAt: NOW - 7_200_000, lastSyncAt: NOW - 7_200_000, lastPushed: 0, lastPulled: 1, lastError: "POST /api/sync/push: invalid_request", lastErrorAt: NOW - 7_200_000, expiresAt: NOW + 1e9,
    },
  ],
  accounts: [{ id: "a1", username: "deepan", devices: 2, tasks: 42, logs: 17, secondsLogged: 36_000, approxBytes: 20_480, lastActiveAt: NOW }],
  config: { deviation: { thresholdPercent: 15 }, focus: { thresholdCount: 3, windowMinutes: 60 } },
  settings: { allowSignUp: true, ollamaModel: "qwen2.5vl:3b", backupKeep: 30 },
  backups: [{ name: "personal-manager-20261206-030000.db", bytes: 2048, at: NOW - 9 * 3_600_000 }],
});

function fakeApi(me: PortalMe | null, extra: Partial<PortalApi> = {}): PortalApi {
  const no = () => Promise.reject(new PortalApiError(500, "not in this test"));
  return {
    me: vi.fn(() => (me ? Promise.resolve(me) : Promise.reject(new PortalApiError(401, "Not signed in")))),
    login: vi.fn(() => Promise.resolve(owner)),
    logout: vi.fn(() => Promise.resolve()),
    changePassword: vi.fn(() => Promise.resolve({ ...owner, mustChangePassword: false })),
    overview: vi.fn(() => Promise.resolve(overview())),
    saveConfig: vi.fn((c) => Promise.resolve(c)),
    saveSettings: vi.fn(() => Promise.resolve(overview().settings)),
    saveBackupKeep: vi.fn(() => Promise.resolve(overview().settings)),
    runBackup: vi.fn(() => Promise.resolve({ output: "ok" })),
    signOutDevice: vi.fn(() => Promise.resolve()),
    renameDevice: vi.fn(() => Promise.resolve()),
    users: vi.fn(() => Promise.resolve({ users: [{ id: "u1", username: "boss", role: "owner" as const, mustChangePassword: false, createdAt: NOW }], roles: { admin: ["devices" as const], viewer: [] } })),
    createUser: no,
    setUserRole: no,
    resetPassword: no,
    deleteUser: no,
    setRolePermissions: vi.fn(() => Promise.resolve()),
    ...extra,
  };
}

afterEach(cleanup);

describe("server portal pages", () => {
  it("signs in, then shows the status strip and every device with its account", async () => {
    const api = fakeApi(null);
    render(<PortalApp api={api} />);
    fireEvent.change(await screen.findByLabelText("Username"), { target: { value: "boss" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "long-password-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByText("1 / 2")).toBeTruthy(); // devices online
    expect(screen.getByText("mac.tail.ts.net")).toBeTruthy();
    expect(screen.getByText("Chrome on Android")).toBeTruthy();
    expect(screen.getByText("Work laptop")).toBeTruthy();
    expect(screen.getAllByText("outdated")).toHaveLength(1); // old1234 ≠ server b1cba5c
    expect(screen.getByText(/invalid_request/)).toBeTruthy();
  });

  it("signs a device out after a second click (no browser dialog)", async () => {
    const api = fakeApi(owner);
    render(<PortalApp api={api} />);
    const row = (await screen.findByText("Work laptop")).closest("tr")!;
    fireEvent.click(within(row).getByRole("button", { name: "Sign out device" }));
    expect(api.signOutDevice).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(within(row).getByRole("button", { name: "Sure? Sign out" })));
    expect(api.signOutDevice).toHaveBeenCalledWith("dev2");
    expect(await screen.findByText(/Device signed out/)).toBeTruthy();
  });

  it("viewers look only: no sign-out buttons, read-only thresholds, no Portal users tab", async () => {
    render(<PortalApp api={fakeApi(viewer)} />);
    await screen.findByText("Work laptop");
    expect(screen.queryByRole("button", { name: "Sign out device" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Portal users" })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Thresholds" }));
    expect((screen.getByLabelText(/Deviation threshold/) as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Save thresholds" })).toBeNull();
  });

  it("saves thresholds", async () => {
    const api = fakeApi(owner);
    render(<PortalApp api={api} />);
    fireEvent.click(await screen.findByRole("tab", { name: "Thresholds" }));
    fireEvent.change(screen.getByLabelText(/Deviation threshold/), { target: { value: "20" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save thresholds" })));
    expect(api.saveConfig).toHaveBeenCalledWith({ deviation: { thresholdPercent: 20 }, focus: { thresholdCount: 3, windowMinutes: 60 } });
  });

  it("owners tick what a role may do", async () => {
    const api = fakeApi(owner);
    render(<PortalApp api={api} />);
    fireEvent.click(await screen.findByRole("tab", { name: "Portal users" }));
    const box = await screen.findByLabelText("viewer: Edit thresholds");
    await act(async () => fireEvent.click(box));
    expect(api.setRolePermissions).toHaveBeenCalledWith("viewer", ["thresholds"]);
  });

  it("a temporary password must be replaced first", async () => {
    render(<PortalApp api={fakeApi({ ...owner, mustChangePassword: true })} />);
    expect(await screen.findByText("Pick your own password")).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Devices" })).toBeNull();
  });

  it("an expired session goes back to sign-in with a note", async () => {
    const api = fakeApi(owner, { overview: vi.fn(() => Promise.reject(new PortalApiError(401, "Signed out"))) });
    render(<PortalApp api={api} />);
    expect(await screen.findByText(/You were signed out/)).toBeTruthy();
  });
});

describe("portal formatting", () => {
  it("names devices and times", () => {
    expect(deviceName("Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) AppleWebKit Version/18 Safari/605")).toBe("Safari on macOS");
    expect(deviceName("Mozilla/5.0 (Linux; Android 12) SamsungBrowser/25 Chrome/120 Mobile")).toBe("Samsung Internet on Android");
    expect(deviceName(null)).toBe("Unknown device");
    expect(ago(null, NOW)).toBe("never");
    expect(ago(NOW - 5 * 60_000, NOW)).toBe("5 min ago");
  });
});
