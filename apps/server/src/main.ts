/**
 * Process entry point: load config, build the container, listen, run
 * housekeeping, shut down cleanly on Ctrl-C / launchd stop.
 */
import { serve } from "@hono/node-server";
import { loadConfig } from "./config.ts";
import { buildContainer } from "./container.ts";

const config = loadConfig();
const container = buildContainer(config);

const runCleanup = () =>
  container.useCases.cleanup
    .execute()
    .then((r) => r.changeLogRows + r.sessions + r.orphanTasks + r.orphanFolders > 0 && console.log("cleanup:", r))
    .catch((err) => console.error("cleanup failed:", err));
void runCleanup();
const cleanupTimer = setInterval(runCleanup, config.cleanupIntervalMs);

const server = serve({ fetch: container.app.fetch, hostname: config.host, port: config.port }, (info) => {
  // The black-box test harness reads this exact line to find the port.
  console.log(`listening on http://${info.address}:${info.port}`);
  console.log(`database: ${config.dbPath}`);
  console.log(config.webDir ? `serving app from: ${config.webDir}` : "app not served (dev: use Vite)");
});

// Behind a proxy (tailscale serve), the backend must keep idle connections
// open LONGER than the proxy does. Node's default (5s) lets the proxy reuse
// a socket Node is closing, and the next request stalls or fails.
if ("keepAliveTimeout" in server) {
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
}

// SERVER PORTAL: a second listener on its own local port (Tailscale does not forward it).
// A busy port must not take the app down: log it and keep serving the app.
let adminServer: ReturnType<typeof serve> | null = null;
if (config.admin.port !== null) {
  adminServer = serve({ fetch: container.adminApp.fetch, hostname: "127.0.0.1", port: config.admin.port }, (info) => {
    console.log(`server portal on http://127.0.0.1:${info.port}`);
  });
  adminServer.on("error", (err: NodeJS.ErrnoException) => {
    console.error(
      err.code === "EADDRINUSE"
        ? `server portal NOT started: port ${config.admin.port} is in use (re-run deploy/install.sh to pick a free one)`
        : `server portal failed: ${err.message}`,
    );
    adminServer = null;
  });
}

let stopping = false;
function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`${signal}: shutting down`);
  clearInterval(cleanupTimer);
  adminServer?.close();
  server.close(() => {
    container.close();
    process.exit(0);
  });
  // SSE connections stay open forever; cut them so close() can finish.
  if ("closeAllConnections" in server) server.closeAllConnections();
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
