/**
 * The SERVER PORTAL pages: a separate build (dist-admin) from the app.
 * Served by the server's portal listener (ADMIN_PORT), never over Tailscale.
 *
 *   dev:   ADMIN_TARGET=http://127.0.0.1:<ADMIN_PORT> npm run dev:admin -w @pm/web
 */
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const ADMIN_TARGET = process.env.ADMIN_TARGET ?? "http://127.0.0.1:3001";

export default defineConfig({
  root: resolve(import.meta.dirname, "admin"),
  plugins: [react()],
  // The server checks the Host header is local: keep it as-is through the proxy.
  server: { port: 5174, host: "127.0.0.1", proxy: { "/api": { target: ADMIN_TARGET, changeOrigin: false } } },
  build: { target: "es2022", outDir: resolve(import.meta.dirname, "dist-admin"), emptyOutDir: true },
});
