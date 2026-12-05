/** The SERVER PORTAL's sections. Each one shows read-only when the role may not change it. */
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { PORTAL_PERMISSIONS, type PortalDevice, type PortalPermission, type PortalRole, type PortalUsers } from "@pm/shared";
import type { SectionProps } from "./Dashboard.tsx";
import { ago, bytes, dateTime, deviceName, hours, isPhone } from "./format.ts";

const PERMISSION_LABEL: Record<PortalPermission, string> = {
  thresholds: "Edit thresholds",
  settings: "Server settings",
  backups: "Backups",
  devices: "Sign out / rename devices",
  users: "Manage portal users",
};

function ReadOnly({ show, children }: { show: boolean; children: ReactNode }) {
  return show ? <p className="pp-muted pp-small">🔒 {children}</p> : null;
}

/** A button that asks "Sure?" on the first click instead of a browser dialog. */
function ConfirmButton({ label, confirm, onConfirm, disabled }: { label: string; confirm: string; onConfirm: () => void; disabled?: boolean }) {
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (!asking) return;
    const t = setTimeout(() => setAsking(false), 4000);
    return () => clearTimeout(t);
  }, [asking]);
  return (
    <button
      className={`pp-btn pp-small-btn${asking ? " pp-danger" : ""}`}
      disabled={disabled}
      onClick={() => {
        if (asking) {
          setAsking(false);
          onConfirm();
        } else setAsking(true);
      }}
    >
      {asking ? confirm : label}
    </button>
  );
}

// ── Devices ──
export function DevicesSection({ api, me, data, act }: SectionProps) {
  const can = me.permissions.includes("devices");
  const serverVersion = data.status.version;
  const rows = [...data.devices].sort(
    (a, b) => a.username.localeCompare(b.username) || Number(b.online) - Number(a.online) || (b.lastSeenAt ?? 0) - (a.lastSeenAt ?? 0),
  );
  return (
    <section className="pp-card">
      <h2>Devices</h2>
      <p className="pp-muted">Every signed-in Personal Manager, and whose account runs it. A green dot means live sync is open right now.</p>
      <ReadOnly show={!can}>Your role can look but not sign out or rename devices.</ReadOnly>
      {rows.length === 0 ? (
        <p className="pp-empty">No devices signed in yet.</p>
      ) : (
        <div className="pp-table-wrap">
          <table className="pp-table">
            <thead>
              <tr>
                <th>Device</th>
                <th>Account</th>
                <th>App version</th>
                <th>Last sync</th>
                <th>First sign-in</th>
                <th>Problems</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <DeviceRow key={d.id} d={d} now={data.now} serverVersion={serverVersion} can={can} act={act} api={api} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function DeviceRow({ d, now, serverVersion, can, act, api }: { d: PortalDevice; now: number; serverVersion: string; can: boolean } & Pick<SectionProps, "act" | "api">) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(d.nickname ?? "");
  const outdated = d.appVersion !== null && serverVersion !== "dev" && d.appVersion !== serverVersion;
  return (
    <tr>
      <td>
        <div className="pp-device">
          <span className={`pp-dot${d.online ? " on" : ""}`} title={d.online ? "Online now" : `Last seen ${ago(d.lastSeenAt, now)}`} />
          <span className="pp-device-icon" aria-hidden>
            {isPhone(d.userAgent) ? "📱" : "💻"}
          </span>
          <div>
            {editing ? (
              <form
                className="pp-inline"
                onSubmit={(e) => {
                  e.preventDefault();
                  void act(() => api.renameDevice(d.id, name.trim() || null)).then((ok) => ok && setEditing(false));
                }}
              >
                <input aria-label="Nickname" autoFocus value={name} maxLength={60} placeholder="e.g. Work laptop" onChange={(e) => setName(e.target.value)} />
                <button className="pp-btn pp-small-btn">Save</button>
                <button type="button" className="pp-btn pp-ghost pp-small-btn" onClick={() => setEditing(false)}>
                  Cancel
                </button>
              </form>
            ) : (
              <div className="pp-strong">
                {d.nickname ?? deviceName(d.userAgent)}
                {can && (
                  <button className="pp-link" onClick={() => setEditing(true)} aria-label={`Rename ${d.nickname ?? deviceName(d.userAgent)}`}>
                    ✎
                  </button>
                )}
              </div>
            )}
            <div className="pp-muted pp-small">
              {d.nickname ? `${deviceName(d.userAgent)} · ` : ""}
              {d.online ? "online now" : `last seen ${ago(d.lastSeenAt, now)}`}
            </div>
          </div>
        </div>
      </td>
      <td>{d.username}</td>
      <td>
        {d.appVersion ?? <span className="pp-muted">unknown</span>}
        {outdated && <span className="pp-badge warn" title={`The server runs ${serverVersion}: reopen the app to update`}>outdated</span>}
      </td>
      <td>
        {ago(d.lastSyncAt, now)}
        {d.lastSyncAt !== null && (
          <div className="pp-muted pp-small" title="changes sent / received in the last sync">
            ↑ {d.lastPushed ?? 0} · ↓ {d.lastPulled ?? 0}
          </div>
        )}
      </td>
      <td className="pp-small">{dateTime(d.createdAt)}</td>
      <td>
        {d.lastError ? (
          <span className="pp-err-text" title={d.lastError}>
            {d.lastError} <span className="pp-muted">({ago(d.lastErrorAt, now)})</span>
          </span>
        ) : (
          <span className="pp-muted">none</span>
        )}
      </td>
      <td>
        {can && (
          <ConfirmButton label="Sign out device" confirm="Sure? Sign out" onConfirm={() => void act(() => api.signOutDevice(d.id), "Device signed out: it must sign in again.")} />
        )}
      </td>
    </tr>
  );
}

// ── Accounts ──
export function AccountsSection({ data }: SectionProps) {
  return (
    <section className="pp-card">
      <h2>Accounts</h2>
      <p className="pp-muted">Counts only: task titles, notes and log contents are never shown here.</p>
      {data.accounts.length === 0 ? (
        <p className="pp-empty">No app accounts yet.</p>
      ) : (
        <div className="pp-account-grid">
          {data.accounts.map((a) => (
            <div key={a.id} className="pp-account">
              <div className="pp-account-head">
                <span className="pp-avatar" aria-hidden>
                  {a.username.slice(0, 1).toUpperCase()}
                </span>
                <div>
                  <div className="pp-strong">{a.username}</div>
                  <div className="pp-muted pp-small">active {ago(a.lastActiveAt, data.now)}</div>
                </div>
              </div>
              <dl className="pp-facts">
                <div>
                  <dt>Devices</dt>
                  <dd>{a.devices}</dd>
                </div>
                <div>
                  <dt>Tasks</dt>
                  <dd>{a.tasks}</dd>
                </div>
                <div>
                  <dt>Logs</dt>
                  <dd>{a.logs}</dd>
                </div>
                <div>
                  <dt>Logged</dt>
                  <dd>{hours(a.secondsLogged)}</dd>
                </div>
                <div>
                  <dt>Storage</dt>
                  <dd>{bytes(a.approxBytes)}</dd>
                </div>
              </dl>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

// ── Thresholds ──
export function ThresholdsSection({ api, me, data, act }: SectionProps) {
  const can = me.permissions.includes("thresholds");
  const [deviation, setDeviation] = useState(String(data.config.deviation.thresholdPercent));
  const [count, setCount] = useState(String(data.config.focus.thresholdCount));
  const [windowMin, setWindowMin] = useState(String(data.config.focus.windowMinutes));

  function save(e: FormEvent) {
    e.preventDefault();
    void act(
      () => api.saveConfig({ deviation: { thresholdPercent: Number(deviation) }, focus: { thresholdCount: Number(count), windowMinutes: Number(windowMin) } }),
      "Thresholds saved: every device picks them up on its next sync.",
    );
  }

  return (
    <section className="pp-card">
      <h2>Thresholds</h2>
      <p className="pp-muted">Used by every device for the Insights lines, green zones and the reason prompt.</p>
      <ReadOnly show={!can}>Your role can look but not change thresholds.</ReadOnly>
      <form className="pp-form pp-grid3" onSubmit={save}>
        <label>
          Deviation threshold (%)
          <input type="number" min={0} max={100} step="any" value={deviation} disabled={!can} onChange={(e) => setDeviation(e.target.value)} required />
          <span className="pp-hint">Ask for a reason above this. Green below it.</span>
        </label>
        <label>
          Focus: tasks per window
          <input type="number" min={1} max={1000} step={1} value={count} disabled={!can} onChange={(e) => setCount(e.target.value)} required />
          <span className="pp-hint">Line at 1 ÷ this ({(100 / Math.max(1, Number(count) || 1)).toFixed(1)}%). Green above it.</span>
        </label>
        <label>
          Focus window (minutes)
          <input type="number" min={1} max={1440} step={1} value={windowMin} disabled={!can} onChange={(e) => setWindowMin(e.target.value)} required />
          <span className="pp-hint">How long one window of focus is.</span>
        </label>
        {can && <button className="pp-btn pp-primary">Save thresholds</button>}
      </form>
    </section>
  );
}

// ── Server settings ──
export function SettingsSection({ api, me, data, act }: SectionProps) {
  const can = me.permissions.includes("settings");
  const [model, setModel] = useState(data.settings.ollamaModel);
  const s = data.status;
  return (
    <section className="pp-card">
      <h2>Server settings</h2>
      <p className="pp-muted">Changes apply right away, with no restart.</p>
      <ReadOnly show={!can}>Your role can look but not change server settings.</ReadOnly>
      <div className="pp-setting">
        <div>
          <div className="pp-strong">Sign-up</div>
          <div className="pp-muted pp-small">Let new people create an app account from the sign-in screen.</div>
        </div>
        <label className="pp-switch">
          <input
            type="checkbox"
            checked={data.settings.allowSignUp}
            disabled={!can}
            onChange={(e) => {
              const allowSignUp = e.target.checked;
              void act(() => api.saveSettings({ allowSignUp }), allowSignUp ? "Sign-up is open." : "Sign-up is closed.");
            }}
          />
          <span>{data.settings.allowSignUp ? "Open" : "Closed"}</span>
        </label>
      </div>
      <form
        className="pp-setting"
        onSubmit={(e) => {
          e.preventDefault();
          void act(() => api.saveSettings({ ollamaModel: model.trim() }), "Photo model saved.");
        }}
      >
        <div>
          <div className="pp-strong">Photo → tasks model</div>
          <div className="pp-muted pp-small">The local Ollama model that reads photos (it must be pulled on this Mac).</div>
        </div>
        <div className="pp-inline">
          <input aria-label="Ollama model" value={model} disabled={!can} onChange={(e) => setModel(e.target.value)} />
          {can && <button className="pp-btn">Save</button>}
        </div>
      </form>
      <h3>Terminal-only</h3>
      <dl className="pp-kv">
        <dt>App port</dt>
        <dd>{s.appPort}</dd>
        <dt>Settings file</dt>
        <dd>
          <code>{s.settingsFile ?? "none (development)"}</code>
        </dd>
        <dt>Change the port</dt>
        <dd>
          <code>deploy/install.sh --port &lt;n&gt;</code>
        </dd>
      </dl>
    </section>
  );
}

// ── Backups ──
export function BackupsSection({ api, me, data, act }: SectionProps) {
  const can = me.permissions.includes("backups");
  const [keep, setKeep] = useState(String(data.settings.backupKeep));
  const [running, setRunning] = useState(false);
  return (
    <section className="pp-card">
      <h2>Backups</h2>
      <p className="pp-muted">
        Daily copies of the database{data.status.backupDir ? <> in <code>{data.status.backupDir}</code></> : null}. To restore, use the terminal (see DEPLOY.md).
      </p>
      <ReadOnly show={!can}>Your role can look but not run or change backups.</ReadOnly>
      <div className="pp-row">
        {can && (
          <button
            className="pp-btn pp-primary"
            disabled={running}
            onClick={() => {
              setRunning(true);
              void act(() => api.runBackup(), "Backup made.").finally(() => setRunning(false));
            }}
          >
            {running ? "Backing up…" : "Back up now"}
          </button>
        )}
        <form
          className="pp-inline"
          onSubmit={(e) => {
            e.preventDefault();
            void act(() => api.saveBackupKeep(Number(keep)), "Saved: older backups are removed at the next backup.");
          }}
        >
          <label className="pp-inline-label">
            Keep the newest
            <input type="number" min={1} max={1000} step={1} value={keep} disabled={!can} onChange={(e) => setKeep(e.target.value)} />
            backups
          </label>
          {can && <button className="pp-btn">Save</button>}
        </form>
      </div>
      {data.backups.length === 0 ? (
        <p className="pp-empty">No backups yet.</p>
      ) : (
        <div className="pp-table-wrap">
          <table className="pp-table">
            <thead>
              <tr>
                <th>Made</th>
                <th>Size</th>
                <th>File</th>
              </tr>
            </thead>
            <tbody>
              {data.backups.map((b) => (
                <tr key={b.name}>
                  <td>
                    {dateTime(b.at)} <span className="pp-muted pp-small">({ago(b.at, data.now)})</span>
                  </td>
                  <td>{bytes(b.bytes)}</td>
                  <td>
                    <code className="pp-small">{b.name}</code>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ── Portal users ──
export function UsersSection({ api, me, act }: SectionProps) {
  const [list, setList] = useState<PortalUsers | null>(null);
  const [form, setForm] = useState<{ username: string; role: PortalRole; password: string }>({ username: "", role: "viewer", password: "" });
  const [resetFor, setResetFor] = useState<string | null>(null);
  const [resetPw, setResetPw] = useState("");
  const owner = me.role === "owner";

  const [loadError, setLoadError] = useState<string | null>(null);
  const reload = () =>
    api.users().then(
      (v) => {
        setList(v);
        setLoadError(null);
      },
      (err: unknown) => setLoadError(err instanceof Error ? err.message : "Could not load portal users"),
    );
  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);
  const change = async (fn: () => Promise<unknown>, done: string) => {
    if (await act(fn, done)) await reload();
  };

  if (!list) return <section className="pp-card pp-muted">{loadError ?? "Loading portal users…"}</section>;
  const roles: PortalRole[] = owner ? ["owner", "admin", "viewer"] : ["admin", "viewer"];

  return (
    <>
      <section className="pp-card">
        <h2>Portal users</h2>
        <p className="pp-muted">People who can open this portal. They can't open the app with these accounts.</p>
        <div className="pp-table-wrap">
          <table className="pp-table">
            <thead>
              <tr>
                <th>User</th>
                <th>Role</th>
                <th>Added</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {list.users.map((u) => {
                const locked = u.role === "owner" && !owner;
                return (
                  <tr key={u.id}>
                    <td>
                      <span className="pp-strong">{u.username}</span>
                      {u.id === me.id && <span className="pp-badge">you</span>}
                      {u.mustChangePassword && <span className="pp-badge warn">temporary password</span>}
                    </td>
                    <td>
                      <select
                        aria-label={`Role of ${u.username}`}
                        value={u.role}
                        disabled={locked}
                        onChange={(e) => void change(() => api.setUserRole(u.id, e.target.value as PortalRole), `${u.username} is now ${e.target.value}.`)}
                      >
                        {(locked ? ["owner" as const] : roles).map((r) => (
                          <option key={r} value={r}>
                            {r}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="pp-small">{dateTime(u.createdAt)}</td>
                    <td className="pp-actions">
                      {!locked &&
                        (resetFor === u.id ? (
                          <form
                            className="pp-inline"
                            onSubmit={(e) => {
                              e.preventDefault();
                              void change(() => api.resetPassword(u.id, resetPw), `Temporary password set for ${u.username}.`).then(() => {
                                setResetFor(null);
                                setResetPw("");
                              });
                            }}
                          >
                            <input aria-label="Temporary password" type="text" minLength={10} placeholder="temporary password" value={resetPw} onChange={(e) => setResetPw(e.target.value)} required />
                            <button className="pp-btn pp-small-btn">Set</button>
                            <button type="button" className="pp-btn pp-ghost pp-small-btn" onClick={() => setResetFor(null)}>
                              Cancel
                            </button>
                          </form>
                        ) : (
                          <button className="pp-btn pp-small-btn" onClick={() => setResetFor(u.id)}>
                            Reset password
                          </button>
                        ))}
                      {!locked && u.id !== me.id && (
                        <ConfirmButton label="Remove" confirm="Sure? Remove" onConfirm={() => void change(() => api.deleteUser(u.id), `${u.username} removed.`)} />
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <h3>Add a portal user</h3>
        <form
          className="pp-form pp-grid4"
          onSubmit={(e) => {
            e.preventDefault();
            void change(() => api.createUser(form), `${form.username} added: they pick their own password at first sign-in.`).then(() =>
              setForm({ username: "", role: "viewer", password: "" }),
            );
          }}
        >
          <label>
            Username
            <input value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} required />
          </label>
          <label>
            Role
            <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as PortalRole })}>
              {roles.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </label>
          <label>
            Temporary password
            <input type="text" minLength={10} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required />
          </label>
          <button className="pp-btn pp-primary">Add user</button>
        </form>
      </section>

      <RolesCard roles={list.roles} owner={owner} onSave={(role, permissions) => change(() => api.setRolePermissions(role, permissions), `What ${role}s may do was saved.`)} />
    </>
  );
}

function RolesCard({
  roles,
  owner,
  onSave,
}: {
  roles: PortalUsers["roles"];
  owner: boolean;
  onSave: (role: "admin" | "viewer", permissions: PortalPermission[]) => Promise<void>;
}) {
  const toggle = (role: "admin" | "viewer", p: PortalPermission) => {
    const has = roles[role].includes(p);
    void onSave(role, has ? roles[role].filter((x) => x !== p) : [...roles[role], p]);
  };
  return (
    <section className="pp-card">
      <h2>What each role may do</h2>
      <p className="pp-muted">Everyone can look. Owners can always do everything.</p>
      <ReadOnly show={!owner}>Only owners change this.</ReadOnly>
      <div className="pp-table-wrap">
        <table className="pp-table pp-matrix">
          <thead>
            <tr>
              <th>Permission</th>
              <th>Owner</th>
              <th>Admin</th>
              <th>Viewer</th>
            </tr>
          </thead>
          <tbody>
            {PORTAL_PERMISSIONS.map((p) => (
              <tr key={p}>
                <td>{PERMISSION_LABEL[p]}</td>
                <td>
                  <input type="checkbox" checked disabled aria-label={`Owner: ${PERMISSION_LABEL[p]}`} />
                </td>
                {(["admin", "viewer"] as const).map((role) => (
                  <td key={role}>
                    <input
                      type="checkbox"
                      aria-label={`${role}: ${PERMISSION_LABEL[p]}`}
                      checked={roles[role].includes(p)}
                      disabled={!owner}
                      onChange={() => toggle(role, p)}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
