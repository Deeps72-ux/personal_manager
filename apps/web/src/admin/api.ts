/**
 * The SERVER PORTAL's calls to its own server (same origin, cookie sign-in).
 * Every change sends the x-pm-portal header the server requires.
 */
import type { AppConfig, PortalMe, PortalOverview, PortalPermission, PortalRole, PortalUser, PortalUsers } from "@pm/shared";

export class PortalApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type Settings = PortalOverview["settings"];

export interface PortalApi {
  me(): Promise<PortalMe>;
  login(username: string, password: string): Promise<PortalMe>;
  logout(): Promise<void>;
  changePassword(current: string, next: string): Promise<PortalMe>;
  overview(): Promise<PortalOverview>;
  saveConfig(c: AppConfig): Promise<AppConfig>;
  saveSettings(patch: { allowSignUp?: boolean; ollamaModel?: string }): Promise<Settings>;
  saveBackupKeep(n: number): Promise<Settings>;
  runBackup(): Promise<{ output: string }>;
  signOutDevice(id: string): Promise<void>;
  renameDevice(id: string, nickname: string | null): Promise<void>;
  users(): Promise<PortalUsers>;
  createUser(u: { username: string; role: PortalRole; password: string }): Promise<PortalUser>;
  setUserRole(id: string, role: PortalRole): Promise<void>;
  resetPassword(id: string, password: string): Promise<void>;
  deleteUser(id: string): Promise<void>;
  setRolePermissions(role: "admin" | "viewer", permissions: PortalPermission[]): Promise<void>;
}

export function httpPortalApi(fetchFn: typeof fetch = (...a) => fetch(...a)): PortalApi {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetchFn(path, {
      method,
      credentials: "same-origin",
      headers: {
        ...(method !== "GET" ? { "x-pm-portal": "1" } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) {
      let message = `Request failed (${res.status})`;
      try {
        message = ((await res.json()) as { message?: string }).message ?? message;
      } catch {
        // not JSON
      }
      throw new PortalApiError(res.status, message);
    }
    return (res.status === 204 ? undefined : await res.json()) as T;
  }
  const id = encodeURIComponent;
  return {
    me: () => call("GET", "/api/me"),
    login: (username, password) => call("POST", "/api/login", { username, password }),
    logout: () => call("POST", "/api/logout"),
    changePassword: (current, next) => call("POST", "/api/password", { current, next }),
    overview: () => call("GET", "/api/overview"),
    saveConfig: (c) => call("PUT", "/api/config", c),
    saveSettings: (patch) => call("PUT", "/api/settings", patch),
    saveBackupKeep: (backupKeep) => call("PUT", "/api/backups/keep", { backupKeep }),
    runBackup: () => call("POST", "/api/backups/run"),
    signOutDevice: (d) => call("POST", `/api/devices/${id(d)}/sign-out`),
    renameDevice: (d, nickname) => call("PUT", `/api/devices/${id(d)}/nickname`, { nickname }),
    users: () => call("GET", "/api/users"),
    createUser: (u) => call("POST", "/api/users", u),
    setUserRole: (u, role) => call("PUT", `/api/users/${id(u)}/role`, { role }),
    resetPassword: (u, password) => call("POST", `/api/users/${id(u)}/password`, { password }),
    deleteUser: (u) => call("DELETE", `/api/users/${id(u)}`),
    setRolePermissions: (role, permissions) => call("PUT", `/api/roles/${role}`, { permissions }),
  };
}
