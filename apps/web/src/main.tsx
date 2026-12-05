/**
 * Composition root of the PWA: the only file that picks concrete adapters.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { registerSW } from "virtual:pwa-register";
import { DexieStore } from "./adapters/dexie-store.ts";
import { HttpRemoteApi } from "./adapters/http-api.ts";
import { SseChannel } from "./adapters/sse-channel.ts";
import { BrowserFileSaver, XlsxLogWriter } from "./adapters/xlsx.ts";
import { FlowActions, FolderActions, LogActions, PhotoActions, PriorityActions, SlotActions, TaskActions, TimerActions } from "./core/actions.ts";
import { PhotoQueue } from "./core/photo-queue.ts";
import { AppConfigStore } from "./core/app-config.ts";
import { AuthService, SessionHolder } from "./core/auth.ts";
import { ExportLogs } from "./core/export-logs.ts";
import { SyncEngine } from "./core/sync-engine.ts";
import { App } from "./ui/App.tsx";
import { ServicesProvider, type Services } from "./ui/services.tsx";
import { applyTheme, readTheme } from "./ui/theme.ts";
import "./ui/styles.css";

// Apply this device's saved appearance before the first render (no flash).
applyTheme(readTheme());

const BASE_URL = ""; // same origin: the Mac server serves both the app and /api
// The build's version (git commit, set by deploy/build-release.mjs); "dev" when run with Vite.
const APP_VERSION: string = import.meta.env.VITE_APP_VERSION || "dev";

const db = new DexieStore("personal-manager");
const holder = new SessionHolder();
const getToken = () => holder.current?.token ?? null;
const api = new HttpRemoteApi({ baseUrl: BASE_URL, getToken, appVersion: APP_VERSION });

let auth: AuthService;
const sync = new SyncEngine({
  store: db,
  api,
  realtime: new SseChannel({ baseUrl: BASE_URL, getToken, appVersion: APP_VERSION }),
  onUnauthorized: () => void auth.expire(),
});
auth = new AuthService({ api, sessions: db, store: db, holder });

const priority = new PriorityActions({ store: db, sync });
const photoQueue = new PhotoQueue({ jobs: db, api, isOnline: () => navigator.onLine });
const CONFIG_KEY = "pm.appConfig";
const config = new AppConfigStore({
  api,
  cache: { read: () => localStorage.getItem(CONFIG_KEY), write: (json) => localStorage.setItem(CONFIG_KEY, json) },
});
const services: Services = {
  store: db,
  holder,
  auth,
  sync,
  tasks: new TaskActions({ store: db, sync }),
  flows: new FlowActions({ store: db, sync }),
  folders: new FolderActions({ store: db, sync }),
  priority,
  slots: new SlotActions({ store: db, sync, priority }),
  logs: new LogActions({ store: db, sync }),
  timer: new TimerActions({ store: db, sync }),
  exporter: new ExportLogs({ store: db, writer: new XlsxLogWriter(), saver: new BrowserFileSaver() }),
  photoQueue,
  photos: new PhotoActions({ store: db, sync }),
  config,
};

// Sync triggers from the browser environment.
window.addEventListener("online", () => {
  sync.requestSync();
  void photoQueue.run();
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    sync.requestSync();
    void photoQueue.run();
  }
});
setInterval(() => {
  if (document.visibilityState === "visible") sync.requestSync();
  // Photos waiting (offline, reader off, Mac asleep): try again every minute.
  void photoQueue.run();
}, 60_000);
void photoQueue.recover();

// Ask the browser not to evict our offline data when storage is low.
void navigator.storage?.persist?.().catch(() => undefined);

// Service worker: caches the app shell so it opens offline; auto-updates.
registerSW({ immediate: true });

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ServicesProvider value={services}>
      <App />
    </ServicesProvider>
  </StrictMode>,
);
