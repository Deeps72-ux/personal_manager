// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uuidv7 } from "@pm/shared";
import { MemoryStore } from "../src/adapters/memory-store.ts";
import { localDay } from "../src/core/insights.ts";
import { DaySheet } from "../src/ui/DaySheet.tsx";
import { ServicesProvider, type Services } from "../src/ui/services.tsx";

const NOW = new Date(2026, 11, 6, 12, 0).getTime(); // Sun 6 Dec 2026, local
const DAY_START = new Date(2026, 11, 4, 0, 0).getTime(); // Fri 4 Dec
const DAY = localDay(DAY_START);

/** Fri 4 Dec with one log of `hours` from midnight, and a task card "Sleep". */
async function renderDay(hours: number) {
  const store = new MemoryStore();
  await store.write(async (tx) => {
    await tx.putTask({ id: uuidv7(1), title: "Sleep", description: null, dueDate: null });
    await tx.putLog({
      id: uuidv7(DAY_START),
      day: DAY,
      seconds: hours * 3600,
      taskTitle: "Dr Stone",
      focus: null,
      deviation: null,
      startMs: DAY_START,
      source: "manual",
    });
  });
  const { container } = render(
    <ServicesProvider value={{ store } as unknown as Services}>
      <DaySheet day={DAY} onBack={() => undefined} />
    </ServicesProvider>,
  );
  await act(async () => undefined);
  await act(async () => undefined);
  return container;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("DaySheet (Log view)", () => {
  it("a full day: entries right after the timeline, a short hint, no task cards", async () => {
    const c = await renderDay(24);
    expect(screen.getByText("Day full · ✕ an entry below to free up time")).toBeTruthy();
    expect(screen.queryByText(/No free time on this day/)).toBeNull();
    expect(screen.queryByRole("group", { name: "Your tasks" }) ?? c.querySelector(".palette")).toBeNull();
    expect(screen.getByRole("button", { name: "Log it" })).toBeTruthy(); // kept, greyed out
    const text = c.textContent ?? "";
    expect(text.indexOf("Entries")).toBeLessThan(text.indexOf("Log it"));
  });

  it("a day with free time: entries first, then the task cards and Log it", async () => {
    const c = await renderDay(8);
    expect(screen.queryByText(/Day full/)).toBeNull();
    const palette = c.querySelector(".palette");
    expect(palette?.textContent).toContain("Sleep");
    const entries = c.querySelector("ul.entries")!;
    // The entries list comes before the cards in the page.
    expect(entries.compareDocumentPosition(palette!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(c.querySelector(".day-split.day-pick button[type=submit]")?.getAttribute("form")).toBe("day-split-form");
  });
});
