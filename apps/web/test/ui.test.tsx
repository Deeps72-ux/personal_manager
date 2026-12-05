// @vitest-environment jsdom
/**
 * UI flows in a simulated browser, with in-memory adapters (no server).
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { todayLocal, type Change, type PullResponse } from "@pm/shared";
import { MemoryPhotoJobs, MemorySessionStore, MemoryStore } from "../src/adapters/memory-store.ts";
import { FlowActions, FolderActions, LogActions, PhotoActions, PriorityActions, SlotActions, TaskActions, TimerActions } from "../src/core/actions.ts";
import { PhotoQueue } from "../src/core/photo-queue.ts";
import { AuthService, SessionHolder } from "../src/core/auth.ts";
import { ExportLogs } from "../src/core/export-logs.ts";
import type { RemoteApi } from "../src/core/ports.ts";
import { SyncEngine } from "../src/core/sync-engine.ts";
import { App } from "../src/ui/App.tsx";
import { ServicesProvider, type Services } from "../src/ui/services.tsx";
import { rankedList } from "../src/core/views.ts";
import { testConfigStore } from "./support/app-config.ts";

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
  localStorage.clear();
});

/** A server stand-in: accepts everything, never has anything new. */
function fakeApi(): RemoteApi & { pushed: Change[] } {
  const pushed: Change[] = [];
  const user = { id: "u1", username: "deepan" };
  const empty: PullResponse = {
    mode: "incremental",
    cursor: 1,
    hasMore: false,
    purgedBefore: null,
    timerStart: null,
    upserts: { tasks: [], placements: [], logEntries: [], priorityHistory: [], folders: [], prioritySlots: [], hiddenActivities: [] },
    deletes: { tasks: [], placements: [], logEntries: [], folders: [], prioritySlots: [], hiddenActivities: [] },
  };
  return {
    pushed,
    signUp: async (c) => ({ token: "t", user: { ...user, username: c.username } }),
    signIn: async (c) => ({ token: "t", user: { ...user, username: c.username } }),
    signOut: async () => undefined,
    push: async (changes) => {
      pushed.push(...changes);
      return { results: changes.map((c) => ({ changeId: c.changeId, status: "applied" as const })) };
    },
    pull: async () => empty,
  };
}

function renderApp() {
  const store = new MemoryStore();
  const holder = new SessionHolder();
  const api = fakeApi();
  const sync = new SyncEngine({ store, api, debounceMs: 5 });
  const saved: string[] = [];
  const priority = new PriorityActions({ store, sync });
  const services: Services = {
    store,
    holder,
    sync,
    auth: new AuthService({ api, sessions: new MemorySessionStore(), store, holder }),
    tasks: new TaskActions({ store, sync }),
    flows: new FlowActions({ store, sync }),
    folders: new FolderActions({ store, sync }),
    priority,
    slots: new SlotActions({ store, sync, priority }),
    logs: new LogActions({ store, sync }),
    timer: new TimerActions({ store, sync }),
    exporter: new ExportLogs({
      store,
      writer: { writeLog: async () => new Blob(["xlsx"]) },
      saver: { save: (_b, name) => void saved.push(name) },
    }),
    photoQueue: new PhotoQueue({ jobs: new MemoryPhotoJobs(), api: { readPhoto: async () => [] } }),
    photos: new PhotoActions({ store, sync }),
    config: testConfigStore(),
  };
  render(
    <ServicesProvider value={services}>
      <App />
    </ServicesProvider>,
  );
  return { services, api, saved, user: userEvent.setup() };
}

async function signUp(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("tab", { name: "Create account" }));
  await user.type(screen.getByLabelText("Username"), "deepan");
  await user.type(screen.getByLabelText("Password"), "password123");
  await user.click(screen.getByRole("button", { name: "Create account" }));
  await screen.findByText("Personal Manager");
  // Every launch starts on Home: open Priority (the old default) like the user does.
  await user.dblClick(await screen.findByRole("button", { name: "Priority" }));
}

const nav = () => within(document.querySelector(".tabs-bottom") as HTMLElement);

/** As the user does: make a task, then "Add to list now" (it goes on top). */
async function listed(services: Services, input: { title: string; folderId?: string }) {
  const t = await services.tasks.create(input);
  await services.priority.addToList({ kind: "task", id: t.id });
  return t;
}

describe("PWA UI", () => {
  it("shows validation errors on the auth screen", async () => {
    const { user } = renderApp();
    await user.type(await screen.findByLabelText("Username"), "ab");
    await user.type(screen.getByLabelText("Password"), "password123");
    // bypass native minLength so our own validation message shows
    (document.querySelector("form") as HTMLFormElement).noValidate = true;
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "username must be at least 3 characters");
  });

  it("HOME: every launch starts on Home (no tabs); double-click a tile opens it; the logo goes back", async () => {
    const { user } = renderApp();
    await user.click(await screen.findByRole("tab", { name: "Create account" }));
    await user.type(screen.getByLabelText("Username"), "deepan");
    await user.type(screen.getByLabelText("Password"), "password123");
    await user.click(screen.getByRole("button", { name: "Create account" }));

    const home = await screen.findByRole("region", { name: "Home" });
    expect(within(home).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Tasks", "Priority", "Log", "Timer", "Insights"]);
    expect(document.querySelector(".tabs-bottom")).toBeNull();
    expect(document.querySelector(".tabs-top")).toBeNull();

    await user.click(within(home).getByRole("button", { name: "Tasks" })); // one click: nothing
    expect(screen.getByRole("region", { name: "Home" })).toBeTruthy();
    await user.dblClick(within(home).getByRole("button", { name: "Tasks" }));
    expect(screen.queryByRole("region", { name: "Home" })).toBeNull();
    expect(nav().getByRole("button", { name: "Tasks" }).getAttribute("aria-current")).toBe("true");

    await user.click(screen.getByRole("button", { name: "Home" }));
    expect(await screen.findByRole("region", { name: "Home" })).toBeTruthy();
    within(screen.getByRole("region", { name: "Home" })).getByRole("button", { name: "Log" }).focus();
    await user.keyboard("{Enter}");
    expect(nav().getByRole("button", { name: "Log" }).getAttribute("aria-current")).toBe("true");
    expect(localStorage.getItem("pm.tab")).toBeNull();
  });

  it("TASKS → PRIORITY: Add to list now puts a task, or a folder's tasks, on top (once); ✕ and Empty list take them off", async () => {
    const { user, api, services } = renderApp();
    await signUp(user);

    await user.click(nav().getByRole("button", { name: /Tasks/ }));
    await user.type(screen.getByLabelText("Title"), "first");
    await user.click(screen.getByRole("button", { name: "Add task" }));
    await user.type(screen.getByLabelText("Title"), "second");
    // No description box in the form: it is written in the task's Notes view.
    expect(screen.queryByLabelText(/Description/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Add task" }));
    await screen.findByText("second");
    // No ranks anywhere in the TASKS tab.
    expect(document.querySelector(".itemlist .rank")).toBeNull();

    // New tasks are not on the list until added.
    await user.click(nav().getByRole("button", { name: /Priority/ }));
    await screen.findByText(/Your list is empty/);
    await user.click(nav().getByRole("button", { name: /Tasks/ }));
    await user.click(await screen.findByRole("button", { name: "Add first to the priority list now" }));
    await screen.findByText(/“first” is #1 on your priority list/);
    await user.click(screen.getByRole("button", { name: "Add second to the priority list now" }));
    await user.click(screen.getByRole("button", { name: "Add second to the priority list now" }));
    await screen.findByText("Already on the list");

    // A folder: its tasks go on top (here one sync task: a row of its own); no folder block.
    await user.click(screen.getByRole("button", { name: /New folder/ }));
    await user.type(screen.getByLabelText("New folder name"), "Work{Enter}");
    const work = (await services.store.listFolders())[0]!;
    await services.folders.moveTask((await services.store.listTasks()).find((t) => t.title === "first")!.id, work.id);
    await user.click(await screen.findByRole("button", { name: "Add Work to the priority list now" }));
    await user.click(screen.getByRole("button", { name: "Open Work, 1 task" }));
    await user.click(await screen.findByRole("button", { name: "Add first to the priority list now" }));
    await screen.findByText("Already on the list");

    await user.click(nav().getByRole("button", { name: /Priority/ }));
    await screen.findByLabelText("1. first");
    const labels = () => [...document.querySelectorAll(".stack-item")].map((li) => li.getAttribute("aria-label"));
    expect(labels()).toEqual(["1. first", "2. second"]);

    await user.click(screen.getByRole("button", { name: "Remove second from the list" }));
    await waitFor(() => expect(labels()).toEqual(["1. first"]));
    await user.click(screen.getByRole("button", { name: "Empty list" }));
    await user.click(within(screen.getByRole("group", { name: "Empty the list?" })).getByRole("button", { name: "Empty" }));
    await screen.findByText(/Your list is empty/);
    expect((await services.store.listTasks()).length).toBe(2); // still tasks

    await user.click(nav().getByRole("button", { name: /Tasks/ }));
    await user.click(within(screen.getByRole("navigation", { name: "Folder path" })).getByRole("button", { name: "Tasks" }));
    await user.click(await screen.findByRole("button", { name: "Remove second" }));
    await user.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(screen.queryByText("second")).toBeNull());

    await waitFor(() =>
      expect(api.pushed.map((c) => c.op).filter((op) => op !== "recordPriority")).toEqual([
        "createTask",
        "createTask",
        "addTaskToList",
        "addTaskToList",
        "createFolder",
        "setTaskFolder",
        "moveTask",
        "removeFromList",
        "removeFromList",
        "setTaskDeleted",
      ]),
    );
  });

  it("NOTES: the 4th view holds the description (not the card) and a dated diary; a deleted task shows Restore", async () => {
    const { user, services } = renderApp();
    await signUp(user);
    const t = await services.tasks.create({ title: "Report" });
    await user.click(nav().getByRole("button", { name: /Tasks/ }));
    await user.dblClick((await screen.findByText("Report")).closest("article")!);
    const page = within(await screen.findByRole("dialog", { name: "Flowchart: Report" }));
    await user.click(page.getByRole("tab", { name: "Notes" }));

    await user.type(page.getByPlaceholderText("What is this task about?"), "quarterly numbers");
    await waitFor(async () => expect((await services.store.listTasks())[0]!.description).toBe("quarterly numbers"));
    await user.type(page.getByLabelText("New diary entry"), "asked Sam for data");
    await user.click(page.getByRole("button", { name: "Add entry" }));
    expect(await page.findByText("asked Sam for data")).toBeTruthy();
    expect((await services.store.listTasks())[0]!.notes?.map((n) => n.text)).toEqual(["asked Sam for data"]);

    // Deleted (e.g. opened from a log): a Restore button brings it back.
    await services.tasks.remove(t.id);
    await user.click(await page.findByRole("button", { name: "Restore" }));
    await waitFor(async () => expect((await services.store.listTasks()).map((x) => x.title)).toEqual(["Report"]));
    // The card itself never shows the description.
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Flowchart: Report" })).toBeNull());
    expect(screen.queryByText("quarterly numbers")).toBeNull();
  });

  it("FLOWCHART: double-click a card (TASKS or PRIORITY) to write steps, see the chart, and follow them", async () => {
    const { user, api, services } = renderApp();
    await signUp(user);
    const t = await listed(services, { title: "Report" });
    await user.click(nav().getByRole("button", { name: /Tasks/ }));

    // A single click does nothing; a double-click opens the flowchart page.
    const card = (await screen.findByText("Report")).closest("article")!;
    await user.click(card);
    expect(screen.queryByRole("dialog", { name: "Flowchart: Report" })).toBeNull();
    await user.dblClick(card);
    const page = within(await screen.findByRole("dialog", { name: "Flowchart: Report" }));
    expect(page.getByRole("tab", { name: "Steps" }).getAttribute("aria-selected")).toBe("true");

    // Steps: a step, a yes/no question with a step for yes, and a loop run twice.
    await user.click(page.getByRole("button", { name: "+ Step" }));
    await user.type(page.getByLabelText("Step 1"), "Open laptop");
    await user.click(page.getAllByRole("button", { name: "+ Decision" }).at(-1)!);
    await user.type(page.getByLabelText("Decision 2"), "Mail over 20");
    const yes = within(document.querySelector(".branch-yes") as HTMLElement);
    await user.click(yes.getByRole("button", { name: "+ Step" }));
    await user.type(yes.getByLabelText("Step 1"), "Archive old mail");
    await user.click(page.getAllByRole("button", { name: "+ Loop" }).at(-1)!);
    await user.type(page.getByLabelText("Loop 3"), "Write a section");
    await user.selectOptions(page.getByLabelText("Repeat how"), "times");
    await user.clear(page.getByLabelText("Times"));
    await user.type(page.getByLabelText("Times"), "2");
    const body = within(document.querySelector(".branch-body") as HTMLElement);
    await user.click(body.getByRole("button", { name: "+ Step" }));
    await user.type(body.getByLabelText("Step 1"), "Type");

    // Undo takes back the last edit; redo puts it back.
    await user.click(page.getByRole("button", { name: "Undo" }));
    expect((page.getAllByLabelText("Step 1").at(-1) as HTMLInputElement).value).toBe("");
    await user.click(page.getByRole("button", { name: "Redo" }));
    expect((page.getAllByLabelText("Step 1").at(-1) as HTMLInputElement).value).toBe("Type");

    // Chart: drawn from the steps.
    await user.click(page.getByRole("tab", { name: "Chart" }));
    const chart = within(page.getByRole("img", { name: "Flowchart" }));
    for (const text of ["Start", "Open laptop", "Mail over 20", "Archive old mail", "End", "Yes", "No", "again", "done"]) {
      expect(chart.getAllByText(text, { exact: false }).length).toBeGreaterThan(0);
    }

    // Follow: one step at a time.
    await user.click(page.getByRole("tab", { name: "Follow" }));
    await page.findByRole("heading", { name: "Open laptop" });
    await user.click(page.getByRole("button", { name: "Next" }));
    await page.findByRole("heading", { name: "Mail over 20" });
    await user.click(page.getByRole("button", { name: "No" }));
    await page.findByRole("heading", { name: "Repeat 2×: Write a section" });
    await user.click(page.getByRole("button", { name: "Start round 1" }));
    await page.findByRole("heading", { name: "Type" });
    expect(page.getByText("Round 1 of 2")).toBeTruthy();
    await user.click(page.getByRole("button", { name: "Next" }));
    await page.findByRole("heading", { name: "Round 1 of 2 done" });
    await user.click(page.getByRole("button", { name: "Round 2 of 2" }));

    // Back (top left) returns to the tab it was opened from.
    await user.click(page.getByRole("button", { name: "Back to Tasks" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Flowchart: Report" })).toBeNull());
    // The browser's / phone's Back button and Esc close it too.
    await user.dblClick((await screen.findByText("Report")).closest("article")!);
    await screen.findByRole("dialog", { name: "Flowchart: Report" });
    window.history.back();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Flowchart: Report" })).toBeNull());
    await user.dblClick((await screen.findByText("Report")).closest("article")!);
    await screen.findByRole("dialog", { name: "Flowchart: Report" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Flowchart: Report" })).toBeNull());

    // Opened again from PRIORITY: it remembers where you stopped.
    await user.click(nav().getByRole("button", { name: /Priority/ }));
    const listed2 = (await screen.findAllByText("Report")).map((e) => e.closest("article")).find(Boolean)!;
    // The card shows a small mark: it has a flowchart.
    expect(within(listed2).getByLabelText("has a flowchart")).toBeTruthy();
    await user.dblClick(listed2);
    const again = within(await screen.findByRole("dialog", { name: "Flowchart: Report" }));
    expect(again.getByRole("tab", { name: "Follow" }).getAttribute("aria-selected")).toBe("true");
    await again.findByRole("heading", { name: "Type" });
    expect(again.getByText("Round 2 of 2")).toBeTruthy();
    await user.click(again.getByRole("button", { name: "Next" }));
    await user.click(await again.findByRole("button", { name: "Continue" }));
    await again.findByRole("heading", { name: "All steps done" });
    await user.click(again.getByRole("button", { name: "Start again" }));
    await again.findByRole("heading", { name: "Open laptop" });

    const saved = (await services.store.listTasks()).find((x) => x.id === t.id)!;
    expect(saved.flow!.nodes.map((n) => n.kind)).toEqual(["step", "decision", "loop"]);
    await waitFor(() => expect(api.pushed.some((c) => c.op === "setTaskFlow")).toBe(true));
    expect(api.pushed.some((c) => c.op === "setTaskFollow")).toBe(true);
  });

  it("TASKS folders: create, open, add inside, path back, Move to…, rename, remove with everything in it", async () => {
    const { user, api } = renderApp();
    await signUp(user);
    await user.click(nav().getByRole("button", { name: /Tasks/ }));

    await user.click(screen.getByRole("button", { name: /New folder/ }));
    await user.type(screen.getByLabelText("New folder name"), "Work{Enter}");
    await user.click(await screen.findByRole("button", { name: "Open Work, 0 tasks" }));
    expect(screen.getByText("No tasks or folders yet.")).toBeTruthy();

    await user.type(screen.getByLabelText("Title"), "inside");
    await user.click(screen.getByRole("button", { name: "Add task" }));
    await screen.findByText("inside");
    await user.click(screen.getByRole("button", { name: /New folder/ }));
    await user.type(screen.getByLabelText("New folder name"), "Deep{Enter}");
    await screen.findByRole("button", { name: "Open Deep, 0 tasks" });

    // The path leads back to the top level; the folder count includes its sub-folders.
    const path = within(screen.getByRole("navigation", { name: "Folder path" }));
    await user.click(path.getByRole("button", { name: "Tasks" }));
    await screen.findByRole("button", { name: "Open Work, 1 task" });
    expect(screen.queryByText("inside")).toBeNull();

    // A duplicate name next to it is refused.
    await user.click(screen.getByRole("button", { name: /New folder/ }));
    await user.type(screen.getByLabelText("New folder name"), "work{Enter}");
    expect((await screen.findByRole("alert")).textContent).toContain("already a folder");
    await user.keyboard("{Escape}");

    // Move to…: a top-level task into Work › Deep.
    await user.type(screen.getByLabelText("Title"), "loose");
    await user.click(screen.getByRole("button", { name: "Add task" }));
    await user.click(await screen.findByRole("button", { name: "Move loose" }));
    const dialog = within(screen.getByRole("dialog", { name: "Move loose" }));
    expect((dialog.getByRole("button", { name: /Tasks/ }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(dialog.getByRole("button", { name: "Deep" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await screen.findByRole("button", { name: "Open Work, 2 tasks" });

    await user.click(screen.getByRole("button", { name: "Rename Work" }));
    const field = screen.getByLabelText("Rename Work");
    await user.clear(field);
    await user.type(field, "Job{Enter}");
    await screen.findByRole("button", { name: "Open Job, 2 tasks" });

    // Remove asks first and says what goes with it.
    await user.click(screen.getByRole("button", { name: "Remove Job" }));
    expect(screen.getByText("Deletes 2 folders and 2 tasks")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Remove" }));
    await screen.findByText("No tasks yet. Add your first one above.");

    // Other tabs never saw folders: the priority list is simply empty again.
    await user.click(nav().getByRole("button", { name: /Priority/ }));
    expect(document.querySelectorAll(".stack-item").length).toBe(0);
    await waitFor(() =>
      expect(api.pushed.map((c) => c.op).filter((op) => op !== "recordPriority")).toEqual([
        "createFolder",
        "createTask",
        "createFolder",
        "createTask",
        "setTaskFolder",
        "renameFolder",
        "setTaskDeleted",
        "setTaskDeleted",
        "setFolderDeleted",
        "setFolderDeleted",
      ]),
    );
  });

  it("cards outside TASKS show the task's own folder (the last one when nested); top-level tasks show none", async () => {
    const { user, services } = renderApp();
    await signUp(user);
    const work = await services.folders.create("Work");
    const deep = await services.folders.create("Deep", work);
    await listed(services, { title: "nested", folderId: deep });
    await listed(services, { title: "loose" });

    await user.click(nav().getByRole("button", { name: /Priority/ }));
    const nested = await screen.findByRole("button", { name: /^\d+\. nested$/ });
    await waitFor(() => expect(nested.querySelector(".folder-chip")?.textContent).toBe("Deep"));
    expect(screen.getByRole("button", { name: /^\d+\. loose$/ }).querySelector(".folder-chip")).toBeNull();

    // Renaming the folder updates the card.
    await services.folders.rename(deep, "Deeper");
    await waitFor(() => expect(nested.querySelector(".folder-chip")?.textContent).toBe("Deeper"));
  });

  it("PRIORITY: rows, no typed ranks; the SYNC / ASYNC button; async cards share a row's rank", async () => {
    const { user, services } = renderApp();
    await signUp(user);
    for (const t of ["C", "B", "A"]) await listed(services, { title: t });
    await user.click(nav().getByRole("button", { name: /Priority/ }));
    const badges = () => [...document.querySelectorAll(".stack-item")].map((li) => li.getAttribute("aria-label"));
    await waitFor(() => expect(badges()).toEqual(["1. A", "2. B", "3. C"]));
    // Ranks can't be typed any more.
    expect(screen.queryByRole("button", { name: /Rank \d+ of/ })).toBeNull();

    // Every card starts sync; the button makes it async (pressed).
    const toggle = (title: string) => screen.getByRole("button", { name: new RegExp(`^${title}: (sync|async)`) });
    expect(toggle("A").getAttribute("aria-pressed")).toBe("false");
    await user.click(toggle("A"));
    await waitFor(() => expect(toggle("A").getAttribute("aria-pressed")).toBe("true"));
    await user.click(toggle("C"));
    await waitFor(() => expect(toggle("C").textContent).toBe("async"));

    // Two async cards in one row share its rank (a drag does this; here the action behind it).
    const id = async (title: string) => (await services.store.listTasks()).find((t) => t.title === title)!.id;
    await services.priority.joinRow(await id("C"), await id("A"));
    await waitFor(() => expect(badges()).toEqual(["1. A", "1. C", "2. B"]));
    expect(document.querySelectorAll(".prow")).toHaveLength(2);
    expect(document.querySelector(".prow.shared")?.querySelectorAll(".stack-item")).toHaveLength(2);

    // Made sync again, a card leaves the row for one of its own, right below.
    await user.click(toggle("C"));
    await waitFor(() => expect(badges()).toEqual(["1. A", "2. C", "3. B"]));
  });

  it("PRIORITY: the schedule icon saves the list shown for a later time (no ✓); the screen goes back to the running list", async () => {
    const { user, services } = renderApp();
    await signUp(user);
    for (const t of ["C", "B", "A"]) await listed(services, { title: t });
    await services.priority.confirm(Date.now() - 1000); // A B C in force
    await user.click(nav().getByRole("button", { name: /Priority/ }));
    await user.click(await screen.findByRole("button", { name: "Remove B from the list" }));
    const labels = () => [...document.querySelectorAll(".stack-item")].map((li) => li.getAttribute("aria-label"));
    await waitFor(() => expect(labels()).toEqual(["1. A", "2. C"]));

    await user.click(screen.getByRole("button", { name: "Schedule this list for a later time" }));
    const dialog = within(screen.getByRole("dialog", { name: "Schedule this list" }));
    expect(dialog.getByLabelText("Date")).toBeTruthy();
    expect(dialog.getByLabelText("From")).toBeTruthy();
    expect(dialog.getByLabelText("To")).toBeTruthy();
    await user.click(dialog.getByRole("button", { name: "Schedule" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const [slot] = await services.store.listSlots();
    expect(slot!.list.entries.map((e) => `${e.title}${e.rank}`)).toEqual(["A1", "C2"]);
    expect(slot!.startMs).toBeGreaterThan(Date.now());
    await waitFor(() => expect(labels()).toEqual(["1. A", "2. B", "3. C"]));
    expect(screen.queryByText(/Next scheduled list/)).toBeNull(); // shown only in the LOG calendar

    // The same times again: refused, naming the clash.
    await user.click(screen.getByRole("button", { name: "Schedule this list for a later time" }));
    await user.click(within(screen.getByRole("dialog", { name: "Schedule this list" })).getByRole("button", { name: "Schedule" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Overlaps the scheduled list/);
  });

  it("LOG → a day → Priority: each list in force with its time; open one to restore it (✓ still needed) or schedule it again", async () => {
    const { user, services } = renderApp();
    await signUp(user);
    for (const t of ["C", "B", "A"]) await listed(services, { title: t });
    const day = todayLocal();
    const [y, m, d] = day.split("-").map(Number) as [number, number, number];
    const at = (h: number) => new Date(y, m - 1, d, h).getTime();
    await services.priority.confirm(at(0) - 1000); // A B C since yesterday
    const c = (await services.store.listTasks()).find((t) => t.title === "C")!;
    await services.priority.move(c.id, 0);
    await services.priority.confirm(Math.min(at(4), Date.now() - 1000)); // C A B

    await user.click(nav().getByRole("button", { name: /Log/ }));
    await user.click(await screen.findByRole("gridcell", { name: new RegExp(`^${day}`) }));
    await user.click(screen.getByRole("tab", { name: "Priority" }));
    const rows = within(await screen.findByRole("list", { name: "Priority lists" }));
    const items = rows.getAllByRole("button");
    expect(items.map((b) => b.querySelector(".prio-kind")!.textContent)).toEqual(["Priority card 1", "Priority card 2"]);
    expect(items[0]!.querySelector(".prio-time")!.textContent).toMatch(/^00:00–/);
    expect(items[1]!.querySelector(".prio-time")!.textContent).toMatch(/–now$/);

    await user.click(items[0]!); // one click opens nothing
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.dblClick(items[0]!);
    let dialog = within(screen.getByRole("dialog", { name: "Priority card 1" }));
    // Each task with its sync/async mode as it was when confirmed.
    expect(dialog.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["#1Async", "#2Bsync", "#3Csync"]);
    await user.click(dialog.getByRole("button", { name: "Restore as current" }));
    await user.click(dialog.getByRole("button", { name: "Restore" }));
    await screen.findByText(/Restored as your current list/);
    const history = (await services.store.listHistory()).length;
    const shown = rankedList(await services.store.listTasks(), await services.store.listPlacements(), await services.store.listFolders());
    expect(shown.map((x) => x.title)).toEqual(["A", "B", "C"]);
    expect((await services.store.listHistory()).length).toBe(history);
    await user.click(dialog.getByRole("button", { name: "Close" }));

    // Schedule it again: pick a date and times for that list.
    await user.dblClick(rows.getAllByRole("button", { name: /^Priority card 2/ })[0]!);
    dialog = within(screen.getByRole("dialog", { name: "Priority card 2" }));
    await user.click(dialog.getByRole("button", { name: "Schedule this list again" }));
    const editor = within(screen.getByRole("dialog", { name: "Schedule this list" }));
    await user.click(editor.getByRole("button", { name: "Schedule" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Schedule this list" })).toBeNull());
    const [slot] = await services.store.listSlots();
    expect(slot!.list.entries.map((e) => e.title)).toEqual(["C", "A", "B"]);
  });

  it("TASKS: new tasks and folders go to the very top, above older folders", async () => {
    const { user } = renderApp();
    await signUp(user);
    await user.click(nav().getByRole("button", { name: /Tasks/ }));
    await user.click(screen.getByRole("button", { name: /New folder/ }));
    await user.type(screen.getByLabelText("New folder name"), "Work{Enter}");
    await screen.findByRole("button", { name: "Open Work, 0 tasks" });
    await user.type(screen.getByLabelText("Title"), "first");
    await user.click(screen.getByRole("button", { name: "Add task" }));
    await user.type(screen.getByLabelText("Title"), "second");
    await user.click(screen.getByRole("button", { name: "Add task" }));
    await screen.findByText("second");
    const rows = () =>
      [...document.querySelectorAll(".itemlist .folder-name, .itemlist .taskcard h3")].map((n) => n.textContent);
    await waitFor(() => expect(rows()).toEqual(["second", "first", "Work"]));
  });

  it("TASKS remembers the open folder on this device", async () => {
    const { user } = renderApp();
    await signUp(user);
    await user.click(nav().getByRole("button", { name: /Tasks/ }));
    await user.click(screen.getByRole("button", { name: /New folder/ }));
    await user.type(screen.getByLabelText("New folder name"), "Work{Enter}");
    await user.click(await screen.findByRole("button", { name: "Open Work, 0 tasks" }));
    await user.click(nav().getByRole("button", { name: /Priority/ }));
    await user.click(nav().getByRole("button", { name: /Tasks/ }));
    expect(await screen.findByText("New task in Work")).toBeTruthy();
  });

  it("LOG: the day's 24 hours as a split bar: pick exact ranges, label them, save; each log shows its priority slices", async () => {
    const { user, services } = renderApp();
    await signUp(user);
    await listed(services, { title: "Sleep" });
    await listed(services, { title: "Task7" }); // list: Task7, Sleep
    const day = todayLocal();
    const [y, m, d] = day.split("-").map(Number) as [number, number, number];
    const at = (h: number) => new Date(y, m - 1, d, h).getTime();
    await services.priority.confirm(at(0) - 1000); // Task7 is #1 from before midnight
    const sleep = (await services.store.listTasks()).find((t) => t.title === "Sleep")!;
    await services.priority.move(sleep.id, 0);
    await services.priority.confirm(at(4)); // Sleep is #1 from 04:00

    await user.click(nav().getByRole("button", { name: /Log/ }));
    await user.click(await screen.findByRole("gridcell", { name: new RegExp(`^${day}`) }));

    // The bar is 2400 px wide on screen: 100 px per hour (jsdom has no layout).
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      right: 2400,
      bottom: 50,
      width: 2400,
      height: 50,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    const rows = () =>
      [...document.querySelectorAll<HTMLElement>(".split-piece")].map((b) =>
        b.getAttribute("aria-label")!.replace(/^(\S+) to (\S+), .*?: (.*)$/, "$1–$2 $3"),
      );
    await waitFor(() => expect(rows()).toEqual(["00:00–00:00 unlogged"]));
    const viewport = () => document.querySelector<HTMLElement>(".splitbar-viewport")!;
    const doubleTap = (x: number) => {
      for (let k = 0; k < 2; k++) {
        fireEvent.pointerDown(viewport(), { pointerId: 1, clientX: x, button: 0, pointerType: "touch" });
        fireEvent.pointerUp(viewport(), { pointerId: 1, clientX: x, button: 0, pointerType: "touch" });
      }
    };
    doubleTap(800); // 08:00
    doubleTap(850); // 08:30
    await waitFor(() => expect(rows()).toEqual(["00:00–08:00 unlogged", "08:00–08:30 unlogged", "08:30–00:00 unlogged"]));
    const piece = (i: number) => document.querySelectorAll<HTMLElement>(".split-piece")[i]!;
    fireEvent.click(piece(0)); // pick (keyboard-style click: at once)
    await user.click(screen.getByRole("button", { name: "Sleep" })); // tap a card to fill the picked piece
    fireEvent.click(piece(1));
    await user.type(screen.getByLabelText("Activity from 08:00 to 08:30"), "Task7");
    expect(rows()).toEqual(["00:00–08:00 Sleep;", "08:00–08:30 Task7", "08:30–00:00 unlogged"]);
    expect(await services.store.listLogsForDay(day)).toEqual([]); // nothing saved yet

    await user.click(screen.getByRole("button", { name: "Log 2 pieces" }));
    const entries = () => within(document.querySelector(".entries") as HTMLElement);
    // Sleep ran under two confirmed orders: one slice each, with that order's #1 and its own score.
    await waitFor(() => expect(entries().getByText("00:00–04:00")).toBeTruthy());
    // One entry per log; under Sleep, each confirmed order in force while it ran, with its own score.
    const text = [...document.querySelectorAll(".entries > .entry")].map((li) => li.textContent);
    expect(text).toHaveLength(2);
    expect(text[0]).toContain("00:00–08:00Sleep");
    const sleepSlices = [...document.querySelectorAll(".entry-slices li")].map((li) => li.textContent);
    expect(sleepSlices).toEqual(["00:00–04:00 priority: Task7 · deviation 33.3%", "04:00–08:00 priority: Sleep · deviation 0%"]);
    expect(text[1]).toContain("08:00–08:30");
    expect(text[1]).toContain("priority: Sleep · deviation 33.3%");
    // Logged time is locked on the bar now.
    await waitFor(() => expect(rows()[0]).toBe("00:00–08:30 Sleep / Task7"));
    expect(piece(0).getAttribute("aria-disabled")).toBe("true");
    // Coloured: each entry has its activity's swatch.
    expect(document.querySelectorAll(".entries .swatch").length).toBe(2);

    await user.click(screen.getByRole("button", { name: "Delete Task7 entry" }));
    await waitFor(() => expect(entries().queryByText("08:00–08:30")).toBeNull());

    // back to the calendar: today shows its total
    await user.click(screen.getByRole("button", { name: "Back to calendar" }));
    const cell = await screen.findByRole("gridcell", { name: `${day}, 8h logged` });
    // Its strip shows the day's logs in their colours, on the clock.
    const strip = [...cell.querySelectorAll<HTMLElement>(".dbar-piece")].map((p) => [p.style.left, p.style.width]);
    expect(strip).toEqual([["0%", `${(8 / 24) * 100}%`]]);
  });

  it("PRIORITY: ✓ is pressable only when the order differs from the confirmed one", async () => {
    const { user, services } = renderApp();
    await signUp(user);
    for (const t of ["B", "A"]) await listed(services, { title: t });
    await user.click(nav().getByRole("button", { name: /Priority/ }));
    const confirm = await screen.findByRole("button", { name: "Confirm this priority order" });
    expect(screen.getByText(/Nothing confirmed yet/)).toBeTruthy();
    await user.click(confirm);
    await waitFor(() => expect(screen.getByRole("button", { name: "Priority order confirmed" })).toHaveProperty("disabled", true));
    expect((await services.store.listHistory()).map((h) => [h.titles, h.confirmed])).toEqual([[["A", "B"], true]]);
    const b = (await services.store.listTasks()).find((t) => t.title === "B")!;
    await services.priority.move(b.id, 0);
    expect(await screen.findByText(/List changed: scores still use the last confirmed list/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Confirm this priority order" })).toHaveProperty("disabled", false);
  });

  it("PRIORITY: the waiting queue opens as a pipeline, oldest at the bottom, and the icon heats up", async () => {
    const { user, services } = renderApp();
    await signUp(user);
    for (const t of ["C", "B", "A"]) await listed(services, { title: t });
    const id = async (title: string) => (await services.store.listTasks()).find((t) => t.title === title)!.id;
    await services.priority.enqueue(await id("B"), Date.now() - 125 * 60_000); // waiting over 2 h
    await services.priority.enqueue(await id("C"), Date.now() - 60_000);

    await user.click(nav().getByRole("button", { name: /Priority/ }));
    await screen.findByLabelText("1. A");
    expect([...document.querySelectorAll(".stack-item")].map((li) => li.getAttribute("aria-label"))).toEqual(["1. A"]);
    const icon = screen.getByRole("button", { name: /Waiting queue: 2 tasks, oldest waiting 2h/ });
    expect(icon.className).toMatch(/pulsing/); // past one hour

    await user.click(icon);
    const dialog = within(screen.getByRole("dialog", { name: "Waiting queue" }));
    expect([...document.querySelectorAll(".queue-card-title")].map((e) => e.textContent)).toEqual(["C", "B"]);
    expect(dialog.getByLabelText(/^B, first in line/)).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("two overlapping timer logs (devices that were apart): the user keeps one", async () => {
    const { user, services } = renderApp();
    await signUp(user);
    const day = todayLocal();
    const [y, m, d] = day.split("-").map(Number) as [number, number, number];
    const at = (h: number) => new Date(y, m - 1, d, h).getTime();
    const timerLog = (id: string, title: string, start: number) => ({
      id,
      day,
      seconds: 3600,
      taskTitle: title,
      focus: null,
      deviation: null,
      startMs: start,
      source: "timer" as const,
    });
    await services.store.write(async (tx) => {
      await tx.putLog(timerLog("0190a000-0000-7000-8000-000000000001", "Phone run", at(1)));
      await tx.putLog(timerLog("0190a000-0000-7000-8000-000000000002", "Laptop run", at(1) + 1800_000));
    });
    const alert = await screen.findByText(/Two timer logs overlap/);
    expect(alert).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Keep Laptop run/ }));
    await waitFor(() => expect(screen.queryByText(/overlap/)).toBeNull());
    expect((await services.store.listLogsForDay(day)).map((l) => l.taskTitle)).toEqual(["Laptop run"]);
  });

  it("export and purge tools", async () => {
    const { user, saved, services } = renderApp();
    await signUp(user);
    await services.logs.add("2025-12-31", 60, "old", new Date(2025, 11, 31, 9).getTime());

    await user.click(nav().getByRole("button", { name: /Log/ }));
    await user.click(screen.getByRole("button", { name: "Export / clean up" }));
    await user.click(screen.getByRole("button", { name: "Download .xlsx" }));
    expect(await screen.findByText(/Saved log_.*\.xlsx/)).toBeTruthy();
    expect(saved).toHaveLength(1);

    const input = screen.getByLabelText("Delete logs before");
    await user.type(input, "2026-01-01");
    await user.click(screen.getByRole("button", { name: "Delete…" }));
    await user.click(screen.getByRole("button", { name: "Yes, delete permanently" }));
    expect(await screen.findByText(/Deleted all logs before 2026-01-01/)).toBeTruthy();
    expect(await services.store.listLogsBetween("2000-01-01", "2100-01-01")).toEqual([]);
  });

  it("appearance switch: per device, remembered, System clears it", async () => {
    const { user } = renderApp();
    await signUp(user);
    await user.click(screen.getByRole("button", { name: "Account" }));
    const group = within(screen.getByRole("group", { name: "Appearance" }));
    expect(group.getByRole("button", { name: "System" }).getAttribute("aria-pressed")).toBe("true");

    await user.click(group.getByRole("button", { name: "Dark" }));
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(localStorage.getItem("pm.theme")).toBe("dark");

    await user.click(group.getByRole("button", { name: "Light" }));
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");

    await user.click(group.getByRole("button", { name: "System" }));
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
    expect(localStorage.getItem("pm.theme")).toBeNull();
  });

  it("sign out warns when changes are not yet synced", async () => {
    const { user, services } = renderApp();
    await signUp(user);
    services.sync.stop(); // keep changes pending
    await services.tasks.create({ title: "unsynced" });
    await user.click(screen.getByRole("button", { name: "Account" }));
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    expect(await screen.findByText(/not synced yet/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Sign out anyway" }));
    expect(await screen.findByRole("tab", { name: "Sign in" })).toBeTruthy();
    expect(await services.store.listTasks()).toEqual([]);
  });
});
