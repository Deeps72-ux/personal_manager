#!/usr/bin/env node
/**
 * Builds a self-contained release in ./release:
 *
 *   release/server.mjs      the whole server in ONE file (no node_modules)
 *   release/migrations/     SQL migrations (read next to server.mjs)
 *   release/web/            the built PWA, served by the server at "/"
 *   release/admin-web/      the server portal pages (served on ADMIN_PORT only)
 *   release/backup.mjs      daily backup job
 *   release/admin-cli.mjs   portal users from the terminal (deploy/admin.sh)
 *   release/app-config.default.json  starting thresholds for app-config.json
 *   release/VERSION         git commit + build time
 *
 * Usage: node deploy/build-release.mjs
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const OUT = join(ROOT, "release");
const run = (cmd, args, env = {}) => execFileSync(cmd, args, { cwd: ROOT, stdio: "inherit", env: { ...process.env, ...env } });
const npx = process.platform === "win32" ? "npx.cmd" : "npx";

// The version: the git commit (+ "-dirty"). The app sends it with every request,
// so the server portal shows which version each device runs.
let commit = "unknown";
try {
  commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT }).toString().trim();
  const dirty = execFileSync("git", ["status", "--porcelain"], { cwd: ROOT }).toString().trim();
  if (dirty) commit += "-dirty";
} catch {
  // not a git checkout
}

console.log("• building the PWA");
run(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "build", "-w", "@pm/web", "--silent"], { VITE_APP_VERSION: commit });

console.log("• building the server portal pages");
run(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "build:admin", "-w", "@pm/web", "--silent"], { VITE_APP_VERSION: commit });

console.log("• bundling the server");
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
run(npx, [
  "rolldown",
  "apps/server/src/main.ts",
  "--platform",
  "node",
  "--format",
  "esm",
  "--file",
  join(OUT, "server.mjs"),
  "--sourcemap",
]);

run(npx, [
  "rolldown",
  "apps/server/src/admin-cli.ts",
  "--platform",
  "node",
  "--format",
  "esm",
  "--file",
  join(OUT, "admin-cli.mjs"),
]);

console.log("• copying migrations, web app, backup job");
cpSync(join(ROOT, "apps/server/src/adapters/sqlite/migrations"), join(OUT, "migrations"), { recursive: true });
cpSync(join(ROOT, "apps/web/dist"), join(OUT, "web"), { recursive: true });
cpSync(join(ROOT, "apps/web/dist-admin"), join(OUT, "admin-web"), { recursive: true });
cpSync(join(ROOT, "deploy/backup.mjs"), join(OUT, "backup.mjs"));
// Thresholds the server starts app-config.json from (read next to server.mjs).
cpSync(join(ROOT, "apps/server/src/app-config.default.json"), join(OUT, "app-config.default.json"));

writeFileSync(join(OUT, "VERSION"), `${commit} built ${new Date().toISOString()}\n`);

for (const f of ["server.mjs", "migrations/001_init.sql", "web/index.html", "web/sw.js", "admin-web/index.html", "backup.mjs", "admin-cli.mjs", "app-config.default.json"]) {
  if (!existsSync(join(OUT, f))) throw new Error(`release is missing ${f}`);
}
console.log(`✓ release ready in ${OUT} (${commit})`);
