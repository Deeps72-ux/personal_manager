/**
 * The SERVER PORTAL pages (their own package, separate from the PWA in apps/web).
 * Built to apps/admin/dist → release/admin-web, served by the server's portal
 * listener (ADMIN_PORT) only, never over Tailscale.
 *
 *   dev:   ADMIN_TARGET=http://127.0.0.1:<ADMIN_PORT> npm run dev -w @pm/admin
 */
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const ADMIN_TARGET = process.env.ADMIN_TARGET ?? "http://127.0.0.1:3001";

export default defineConfig({
  plugins: [react()],
  // The server checks the Host header is local: keep it as-is through the proxy.
  server: { port: 5174, host: "127.0.0.1", proxy: { "/api": { target: ADMIN_TARGET, changeOrigin: false } } },
  build: { target: "es2022", sourcemap: true },
});
