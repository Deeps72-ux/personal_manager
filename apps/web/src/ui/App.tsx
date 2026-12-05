import { useEffect, useRef, useState } from "react";
import type { User } from "@pm/shared";
import { AuthScreen } from "./AuthScreen.tsx";
import { ConflictBanner } from "./ConflictBanner.tsx";
import { FolderNamesProvider } from "./folder-chip.tsx";
import { FlowOpener } from "./flow-opener.tsx";
import { FlowPage } from "./FlowPage.tsx";
import { ReasonPromptProvider } from "./reason-prompt.tsx";
import { activeFeatures } from "./features.tsx";
import { Home } from "./Home.tsx";
import { useLive, useServices } from "./services.tsx";
import { SyncBadge } from "./SyncBadge.tsx";
import { useTheme, type ThemeChoice } from "./theme.ts";

const FEATURE_LIST = activeFeatures();

/** The start screen: shown on every launch, and when the logo is pressed. */
const HOME = "home";

export function App() {
  const { auth, holder, sync, priority, config } = useServices();
  const [user, setUser] = useState<User | null | "loading">("loading");
  const [expired, setExpired] = useState(false);

  useEffect(() => {
    let alive = true;
    void auth.restore().then((u) => alive && setUser(u));
    const off = holder.subscribe((s) => {
      // Signed out by the server (not by the user): explain it on the login screen.
      if (!s) setExpired(sync.getStatus().state === "unauthorized");
      setUser(s?.user ?? null);
    });
    return () => {
      alive = false;
      off();
    };
  }, [auth, holder, sync]);

  useEffect(() => {
    if (!user || user === "loading") return;
    sync.start();
    // After each finished sync the local copy is current: make sure the
    // PRIORITY HISTORY has a confirmed snapshot (first run after the upgrade).
    // Then start or end any SCHEDULED priority list that is due (also every few seconds).
    const due = () => void priority.applyDueSlots().catch((err: unknown) => console.error(err));
    let last = sync.getStatus().state;
    // The thresholds (server's app-config.json): now, and after every finished sync.
    const refreshConfig = () => void config?.refresh();
    refreshConfig();
    const off = sync.subscribe((s) => {
      if (s.state === "idle" && last !== "idle") {
        refreshConfig();
        void priority
          .ensureConfirmedStart()
          .catch((err: unknown) => console.error(err))
          .finally(due);
      }
      last = s.state;
    });
    due();
    const tick = setInterval(due, 10_000);
    return () => {
      off();
      clearInterval(tick);
      sync.stop();
    };
  }, [user, sync, priority, config]);

  if (user === "loading") return <div className="splash" aria-busy="true" />;
  if (!user) return <AuthScreen expired={expired} onDone={() => setExpired(false)} />;
  return <Shell user={user} />;
}

function Shell({ user }: { user: User }) {
  // Always starts on Home (the last open section is no longer remembered).
  const [tab, setTab] = useState<string>(HOME);
  const [flowTask, setFlowTask] = useState<string | null>(null);
  const topbar = useRef<HTMLElement>(null);
  // Sticky headers sit right under the top bar, whatever its real height.
  useEffect(() => {
    const el = topbar.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const set = () => document.documentElement.style.setProperty("--topbar-h", `${el.getBoundingClientRect().height}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    try {
      localStorage.removeItem("pm.tab"); // older versions remembered the last tab
    } catch {
      // private mode
    }
  }, []);
  const choose = (t: string) => {
    if (FEATURE_LIST.some((f) => f.id === t)) setTab(t);
  };
  const home = tab === HOME;

  return (
    <div className="shell">
      <header className="topbar" ref={topbar}>
        {/* The logo (on small phones only the image shows) opens Home. */}
        <button className="brand" aria-label="Home" aria-current={home ? "page" : undefined} onClick={() => setTab(HOME)}>
          <img src="/favicon.svg" alt="" width={26} height={26} />
          <span>Personal Manager</span>
        </button>
        {!home && (
          <nav className="tabs tabs-top" aria-label="Sections">
            {FEATURE_LIST.map(({ id, label }) => (
              <button key={id} className={tab === id ? "active" : ""} aria-current={tab === id} onClick={() => choose(id)}>
                {label}
              </button>
            ))}
          </nav>
        )}
        <div className="topbar-right">
          <SyncBadge />
          <UserMenu user={user} />
        </div>
      </header>

      <main className="content">
        <ConflictBanner />
        <ReasonPromptProvider>
          <FolderNamesProvider>
            <FlowOpener.Provider value={setFlowTask}>
              {home ? <Home features={FEATURE_LIST} open={choose} /> : FEATURE_LIST.map(({ id, View }) => id === tab && <View key={id} navigate={choose} />)}
            </FlowOpener.Provider>
          </FolderNamesProvider>
        </ReasonPromptProvider>
        {flowTask && (
          <FlowPage
            key={flowTask}
            taskId={flowTask}
            from={FEATURE_LIST.find((f) => f.id === tab)?.label ?? "the list"}
            onClose={() => setFlowTask(null)}
          />
        )}
      </main>

      {!home && (
        <nav className="tabs tabs-bottom" aria-label="Sections">
          {FEATURE_LIST.map(({ id, label, Icon }) => (
            <button key={id} className={tab === id ? "active" : ""} aria-current={tab === id} onClick={() => choose(id)}>
              <Icon />
              <span>{label}</span>
            </button>
          ))}
        </nav>
      )}
    </div>
  );
}

const THEMES: { id: ThemeChoice; label: string }[] = [
  { id: "system", label: "System" },
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
];

/** Per-device appearance: remembered on this device only, never synced. */
function AppearancePicker() {
  const [theme, setTheme] = useTheme();
  return (
    <div role="group" aria-label="Appearance">
      <div className="menu-label">Appearance (this device)</div>
      <div className="segmented three">
        {THEMES.map((t) => (
          <button key={t.id} type="button" aria-pressed={theme === t.id} onClick={() => setTheme(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function UserMenu({ user }: { user: User }) {
  const { auth } = useServices();
  // Read the outbox directly: the SyncEngine may be stopped (e.g. expired session).
  const pending = useLive(async (s) => (await s.store.listOutbox()).length, []) ?? 0;
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);

  return (
    <div className="usermenu">
      <button className="ghost avatar" onClick={() => setOpen(!open)} aria-expanded={open} aria-label="Account">
        {user.username.slice(0, 1).toUpperCase()}
      </button>
      {open && (
        <div className="menu" role="menu">
          <div className="menu-user">
            Signed in as <strong>{user.username}</strong>
          </div>
          <AppearancePicker />
          {!confirm ? (
            <button className="danger-text" onClick={() => (pending > 0 ? setConfirm(true) : void auth.signOut())}>
              Sign out
            </button>
          ) : (
            <div className="confirm">
              <p>
                {pending} change{pending === 1 ? " is" : "s are"} not synced yet and will be lost on this device.
              </p>
              <button className="danger" onClick={() => void auth.signOut()}>
                Sign out anyway
              </button>
              <button className="ghost" onClick={() => setConfirm(false)}>
                Cancel
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
