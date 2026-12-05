/**
 * SERVER PORTAL shell: sign-in → (forced new password) → dashboard.
 *
 *   loading ──► signed out ──login──► must change password? ──► dashboard
 *                  ▲                                               │
 *                  └───────── 401 (idle 30 min, signed out) ───────┘
 */
import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { PortalMe } from "@pm/shared";
import { PortalApiError, type PortalApi } from "./api.ts";
import { Dashboard } from "./Dashboard.tsx";

type Phase = { kind: "loading" } | { kind: "signedOut"; note: string | null } | { kind: "in"; me: PortalMe };

export function PortalApp({ api }: { api: PortalApi }) {
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });

  useEffect(() => {
    api.me().then(
      (me) => setPhase({ kind: "in", me }),
      () => setPhase({ kind: "signedOut", note: null }),
    );
  }, [api]);

  const lost = useCallback(() => setPhase({ kind: "signedOut", note: "You were signed out (idle for 30 minutes, or your password changed)." }), []);

  if (phase.kind === "loading") return <div className="pp-center pp-muted">Loading…</div>;
  if (phase.kind === "signedOut") return <SignIn api={api} note={phase.note} onIn={(me) => setPhase({ kind: "in", me })} />;
  if (phase.me.mustChangePassword) {
    return (
      <div className="pp-center">
        <div className="pp-card pp-auth">
          <Brand />
          <h1>Pick your own password</h1>
          <p className="pp-muted">You signed in with a temporary password. Choose a new one to continue.</p>
          <PasswordForm api={api} onDone={(me) => setPhase({ kind: "in", me })} onLost={lost} />
        </div>
      </div>
    );
  }
  return (
    <Dashboard
      api={api}
      me={phase.me}
      onLost={lost}
      onSignOut={() => {
        void api.logout().catch(() => undefined);
        setPhase({ kind: "signedOut", note: null });
      }}
    />
  );
}

export function Brand() {
  return (
    <div className="pp-brand">
      <img src="/favicon.svg" alt="" width={28} height={28} />
      <span>
        Personal Manager <b>Server portal</b>
      </span>
    </div>
  );
}

function SignIn({ api, note, onIn }: { api: PortalApi; note: string | null; onIn: (me: PortalMe) => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onIn(await api.login(username, password));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed");
      setBusy(false);
    }
  }

  return (
    <div className="pp-center">
      <form className="pp-card pp-auth" onSubmit={submit}>
        <Brand />
        <h1>Sign in</h1>
        <p className="pp-muted">Opens only on this Mac. Portal users are separate from app accounts.</p>
        {note && <p className="pp-note">{note}</p>}
        <label>
          Username
          <input autoFocus autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required />
        </label>
        <label>
          Password
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        {error && <p className="pp-error" role="alert">{error}</p>}
        <button className="pp-btn pp-primary" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
        <p className="pp-muted pp-small">
          No portal user yet? In Terminal: <code>deploy/admin.sh create &lt;name&gt;</code>
        </p>
      </form>
    </div>
  );
}

export function PasswordForm({ api, onDone, onLost }: { api: PortalApi; onDone: (me: PortalMe) => void; onLost: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (next !== again) return setError("The two new passwords are different");
    try {
      onDone(await api.changePassword(current, next));
    } catch (err) {
      if (err instanceof PortalApiError && err.status === 401) return onLost();
      setError(err instanceof Error ? err.message : "Could not change the password");
    }
  }

  return (
    <form className="pp-form" onSubmit={submit}>
      <label>
        Current password
        <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
      </label>
      <label>
        New password (at least 10 characters)
        <input type="password" autoComplete="new-password" minLength={10} value={next} onChange={(e) => setNext(e.target.value)} required />
      </label>
      <label>
        New password again
        <input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} required />
      </label>
      {error && <p className="pp-error" role="alert">{error}</p>}
      <button className="pp-btn pp-primary">Save new password</button>
    </form>
  );
}
