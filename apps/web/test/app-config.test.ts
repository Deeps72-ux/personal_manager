/** The APP CONFIG on the device: fetched from the server, kept for offline. */
import { describe, expect, it } from "vitest";
import type { AppConfig } from "@pm/shared";
import { AppConfigStore } from "../src/core/app-config.ts";
import { TEST_CONFIG } from "./support/app-config.ts";

function memoryCache(initial: string | null = null) {
  let saved = initial;
  return { read: () => saved, write: (j: string) => void (saved = j), get saved() { return saved; } };
}

describe("AppConfigStore", () => {
  it("has nothing until the server answers; then keeps a copy and tells listeners", async () => {
    const cache = memoryCache();
    const store = new AppConfigStore({ api: { getConfig: async () => TEST_CONFIG }, cache });
    expect(store.current).toBeNull();
    const seen: (AppConfig | null)[] = [];
    store.subscribe((c) => seen.push(c));
    await store.refresh();
    expect(store.current).toEqual(TEST_CONFIG);
    expect(JSON.parse(cache.saved!)).toEqual(TEST_CONFIG);
    expect(seen).toEqual([TEST_CONFIG]);
    await store.refresh(); // unchanged: no new notice
    expect(seen).toHaveLength(1);
  });

  it("starts from the kept copy and keeps it when offline", async () => {
    const cache = memoryCache(JSON.stringify(TEST_CONFIG));
    const store = new AppConfigStore({ api: { getConfig: async () => Promise.reject(new Error("offline")) }, cache });
    expect(store.current).toEqual(TEST_CONFIG);
    await store.refresh();
    expect(store.current).toEqual(TEST_CONFIG);
  });

  it("ignores a broken kept copy", () => {
    const store = new AppConfigStore({ api: { getConfig: async () => TEST_CONFIG }, cache: memoryCache("{oops") });
    expect(store.current).toBeNull();
  });
});
