// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uuidv7 } from "@pm/shared";
import { MemoryStore } from "../src/adapters/memory-store.ts";
import { localDay } from "../src/core/insights.ts";
import { DayPriority } from "../src/ui/DayPriority.tsx";
import { FlowOpener } from "../src/ui/flow-opener.tsx";
import { ServicesProvider, type Services } from "../src/ui/services.tsx";

const NOW = new Date(2026, 11, 6, 12, 0).getTime();
const at = (h: number, m = 0) => new Date(2026, 10, 26, h, m).getTime(); // Thu 26 Nov 2026
const DAY = localDay(at(0));

async function renderDay(opened: string[] = []) {
  const store = new MemoryStore();
  const live = { id: uuidv7(1), title: "Live task", description: null, dueDate: null };
  const soft = { id: uuidv7(2), title: "Soft deleted", description: null, dueDate: null, deletedAt: 5 };
  const gone = uuidv7(3); // hard-deleted: no row
  await store.write(async (tx) => {
    await tx.putTask(live);
    await tx.putTask(soft);
    await tx.putSnapshot({ id: uuidv7(at(9, 2)), at: at(9, 2), titles: ["Soft deleted", "Live task", "Gone"], ranks: [1, 2, 3], taskIds: [soft.id, live.id, gone], folderIds: [null, null, null], confirmed: true });
    await tx.putSnapshot({ id: uuidv7(at(13, 39)), at: at(13, 39), titles: ["Live task"], ranks: [1], taskIds: [live.id], folderIds: [null], confirmed: true });
  });
  render(
    <ServicesProvider value={{ store } as unknown as Services}>
      <FlowOpener.Provider value={(id) => opened.push(id)}>
        <DayPriority day={DAY} />
      </FlowOpener.Provider>
    </ServicesProvider>,
  );
  await act(async () => undefined);
  return { live, soft };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("DayPriority (Calendar → Priority)", () => {
  it("one card per list: time range + 'Priority card N', no kind labels", async () => {
    await renderDay();
    const cards = within(screen.getByRole("list", { name: "Priority lists" })).getAllByRole("button");
    expect(cards.map((c) => c.textContent)).toEqual([
      "09:02–13:39Priority card 1",
      "13:39–24:00Priority card 2",
    ]);
    expect(screen.queryByText(/Confirmed|Back after|Scheduled list/)).toBeNull();
    // The bar's blocks carry the same names.
    expect(screen.getAllByRole("button", { name: /^Priority card \d, / })).toHaveLength(4);
  });

  it("a single click does nothing; a double-click opens the list, with links instead of strikethrough", async () => {
    const opened: string[] = [];
    const { live, soft } = await renderDay(opened);
    const card = screen.getAllByRole("button", { name: /^Priority card 1, / })[0]!;
    fireEvent.click(card);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.doubleClick(card);
    const dialog = screen.getByRole("dialog", { name: "Priority card 1" });
    expect(dialog.querySelector(".gone")).toBeNull();
    // Soft-deleted: a link + "deleted"; live: a link; hard-deleted: plain + "removed".
    expect(screen.getByRole("button", { name: "Soft deleted" }).getAttribute("title")).toContain("deleted task");
    expect(screen.getByText("deleted")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Gone" })).toBeNull();
    expect(screen.getByText("removed")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Soft deleted" }));
    expect(opened).toEqual([soft.id]);
    expect(screen.queryByRole("dialog")).toBeNull(); // closed, so the task window shows

    fireEvent.doubleClick(screen.getAllByRole("button", { name: /^Priority card 1, / })[0]!);
    fireEvent.click(screen.getByRole("button", { name: "Live task" }));
    expect(opened).toEqual([soft.id, live.id]);
  });

  it("each task shows sync/async: saved with newer lists; older lists tag only shared ranks as async", async () => {
    const store = new MemoryStore();
    await store.write(async (tx) => {
      // An older list (no modes): B and C shared rank 2, an async row; A alone is unknown.
      await tx.putSnapshot({ id: uuidv7(at(8)), at: at(8), titles: ["A", "B", "C"], ranks: [1, 2, 2], confirmed: true });
      // A newer list: modes saved.
      await tx.putSnapshot({ id: uuidv7(at(10)), at: at(10), titles: ["A", "B"], ranks: [1, 2], taskIds: [uuidv7(7), uuidv7(8)], folderIds: [null, null], modes: ["sync", "async"], confirmed: true });
    });
    render(
      <ServicesProvider value={{ store } as unknown as Services}>
        <DayPriority day={DAY} />
      </ServicesProvider>,
    );
    await act(async () => undefined);
    const tags = () => [...document.querySelectorAll(".period-list li")].map((li) => li.querySelector(".period-mode")?.textContent ?? "-");
    fireEvent.doubleClick(screen.getAllByRole("button", { name: /^Priority card 1, / })[0]!);
    expect(tags()).toEqual(["-", "async", "async"]);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.doubleClick(screen.getAllByRole("button", { name: /^Priority card 2, / })[0]!);
    expect(tags()).toEqual(["sync", "async"]);
  });
});
