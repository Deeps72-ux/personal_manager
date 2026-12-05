/**
 * The SERVER PORTAL dashboard: a status strip, then one section at a time.
 *
 *   ┌ Personal Manager Server portal ─────────────── boss · owner  [Sign out] ┐
 *   │ [Server] [Devices online] [Accounts] [Database] [Last backup] [Tailscale]│
 *   │ Devices | Accounts | Thresholds | Server settings | Backups | Portal users│
 *   │ ...section...                                                            │
 *   └──────────────────────────────────────────────────────────────────────────┘
 *
 * The overview reloads every 15 s, so online dots and syncs stay current.
 */
import { useCallback, useEffect, useState } from "react";
import type { PortalMe, PortalOverview } from "@pm/shared";
import { PortalApiError, type PortalApi } from "./api.ts";
import { ago, bytes, dateTime } from "./format.ts";
import { Brand, PasswordForm } from "./PortalApp.tsx";
import { AccountsSection, BackupsSection, DevicesSection, SettingsSection, ThresholdsSection, UsersSection } from "./sections.tsx";

const REFRESH_MS = 15_000;

type Tab = "devices" | "accounts" | "thresholds" | "settings" | "backups" | "users" | "password";

export interface SectionProps {
  api: PortalApi;
  me: PortalMe;
  data: PortalOverview;
  /** Run a change: shows its error, reloads the overview after. */
  act: (fn: () => Promise<unknown>, done?: string) => Promise<boolean>;
}

export function Dashboard({ api, me, onLost, onSignOut }: { api: PortalApi; me: PortalMe; onLost: () => void; onSignOut: () => void }) {
  const [data, setData] = useState<PortalOverview | null>(null);
  const [tab, setTab] = useState<Tab>("devices");
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api.overview());
    } catch (err) {
      if (err instanceof PortalApiError && err.status === 401) onLost();
      else setMessage({ kind: "error", text: err instanceof Error ? err.message : "Could not load" });
    }
  }, [api, onLost]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(t);
  }, [load]);

  const act = useCallback(
    async (fn: () => Promise<unknown>, done?: string) => {
      setMessage(null);
      try {
        await fn();
        if (done) setMessage({ kind: "ok", text: done });
        await load();
        return true;
      } catch (err) {
        if (err instanceof PortalApiError && err.status === 401) onLost();
        else setMessage({ kind: "error", text: err instanceof Error ? err.message : "That did not work" });
        return false;
      }
    },
    [load, onLost],
  );

  const tabs: { id: Tab; label: string }[] = [
    { id: "devices", label: "Devices" },
    { id: "accounts", label: "Accounts" },
    { id: "thresholds", label: "Thresholds" },
    { id: "settings", label: "Server settings" },
    { id: "backups", label: "Backups" },
    ...(me.permissions.includes("users") ? [{ id: "users" as const, label: "Portal users" }] : []),
  ];

  return (
    <div className="pp-page">
      <header className="pp-top">
        <Brand />
        <div className="pp-who">
          <span className="pp-chip">
            {me.username} · {me.role}
          </span>
          <button className="pp-btn pp-ghost" onClick={() => setTab("password")}>
            Change password
          </button>
          <button className="pp-btn" onClick={onSignOut}>
            Sign out
          </button>
        </div>
      </header>

      {data ? <StatusStrip data={data} /> : <div className="pp-muted pp-pad">Loading the server overview…</div>}

      <nav className="pp-tabs" role="tablist">
        {tabs.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? "on" : ""} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </nav>

      {message && (
        <p className={message.kind === "ok" ? "pp-ok" : "pp-error"} role={message.kind === "error" ? "alert" : "status"}>
          {message.text}
          <button className="pp-x" aria-label="Dismiss" onClick={() => setMessage(null)}>
            ×
          </button>
        </p>
      )}

      <main className="pp-main">
        {tab === "password" ? (
          <section className="pp-card">
            <h2>Change your password</h2>
            <PasswordForm
              api={api}
              onLost={onLost}
              onDone={() => {
                setMessage({ kind: "ok", text: "Password changed. Your other portal sessions were signed out." });
                setTab("devices");
              }}
            />
          </section>
        ) : data ? (
          <Section tab={tab} props={{ api, me, data, act }} />
        ) : null}
      </main>
    </div>
  );
}

function Section({ tab, props }: { tab: Exclude<Tab, "password">; props: SectionProps }) {
  switch (tab) {
    case "devices":
      return <DevicesSection {...props} />;
    case "accounts":
      return <AccountsSection {...props} />;
    case "thresholds":
      return <ThresholdsSection {...props} />;
    case "settings":
      return <SettingsSection {...props} />;
    case "backups":
      return <BackupsSection {...props} />;
    case "users":
      return <UsersSection {...props} />;
  }
}

function StatusStrip({ data }: { data: PortalOverview }) {
  const s = data.status;
  const online = data.devices.filter((d) => d.online).length;
  const last = data.backups[0] ?? null;
  const stale = last === null || data.now - last.at > 2 * 86_400_000;
  return (
    <div className="pp-stats">
      <Stat label="Server" value={<><span className="pp-dot on" /> Running</>} sub={`version ${s.version} · up since ${dateTime(s.startedAt)}`} />
      <Stat label="Devices online" value={`${online} / ${data.devices.length}`} sub="live sync open right now" />
      <Stat label="Accounts" value={String(data.accounts.length)} sub={data.settings.allowSignUp ? "sign-up open" : "sign-up closed"} />
      <Stat label="Database" value={bytes(s.databaseBytes)} sub={`Node ${s.nodeVersion} · app port ${s.appPort}`} />
      <Stat label="Last backup" value={last ? ago(last.at, data.now) : "none yet"} sub={`${data.backups.length} kept (max ${data.settings.backupKeep})`} warn={stale} />
      <Stat label="Tailscale" value={s.tailscale ? "Connected" : "Not connected"} sub={s.tailscale ?? "devices can't reach the server"} warn={!s.tailscale} />
    </div>
  );
}

function Stat({ label, value, sub, warn = false }: { label: string; value: React.ReactNode; sub: string; warn?: boolean }) {
  return (
    <div className={`pp-stat${warn ? " warn" : ""}`}>
      <div className="pp-stat-label">{label}</div>
      <div className="pp-stat-value">{value}</div>
      <div className="pp-stat-sub" title={sub}>
        {sub}
      </div>
    </div>
  );
}
