/**
 * HEXAGONAL RULE, checked on every test run: the core (domain, application,
 * ports) never imports an adapter. Only container.ts connects the two.
 *
 *   adapters ──► application ──► ports / domain      (never the other way)
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "../src");
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : []));
const imports = (file: string) => [...readFileSync(file, "utf8").matchAll(/^\s*(?:import|export)[^;]*?from\s+"([^"]+)"/gm)].map((m) => m[1]!);

describe("hexagonal architecture", () => {
  it("domain, application and ports never import adapters (or the container)", () => {
    const bad: string[] = [];
    for (const layer of ["domain", "application", "ports"]) {
      for (const f of files(join(SRC, layer))) {
        for (const spec of imports(f)) {
          if (/\/adapters\/|container\.ts$|^node:sqlite$|^hono/.test(spec)) bad.push(`${relative(SRC, f)} → ${spec}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it("domain and ports don't depend on application code", () => {
    const bad: string[] = [];
    for (const layer of ["domain", "ports"]) {
      for (const f of files(join(SRC, layer))) for (const spec of imports(f)) if (spec.includes("/application/")) bad.push(`${relative(SRC, f)} → ${spec}`);
    }
    expect(bad).toEqual([]);
  });
});
