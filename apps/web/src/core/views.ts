/**
 * Pure helpers that shape data for display. No storage, no side effects.
 */
import {
  activityKey,
  compareRanked,
  hasTextAfterSeparator,
  daysInMonth,
  sumSeconds,
  uuidv7Time,
  type Day,
  type Folder,
  type HiddenActivity,
  type LogEntry,
  type PlanEntry,
  type Placement,
  type Task,
  type TaskMode,
} from "@pm/shared";
import { buildFolderTree, type FolderTree } from "./folders.ts";

/** Every placed task in rank order (id tie-break), queued ones included. Same on every device. */
export function priorityOrder(tasks: readonly Task[], placements: readonly Placement[]): Task[] {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  return placements
    .map((p) => ({ id: p.taskId, rank: p.rank }))
    .sort(compareRanked)
    .map((r) => byId.get(r.id))
    .filter((t): t is Task => t !== undefined);
}

export const isQueued = (p: Placement): boolean => p.queuedAt !== null && p.queuedAt !== undefined;

export interface QueuedTask {
  task: Task;
  queuedAt: number;
}

/**
 * What is on the PRIORITY list: the visible task cards (placements not
 * queued) and the FOLDER blocks (folders with a `listRank`), by their order
 * key. While a folder is on the list, nothing inside it (tasks or folders,
 * at any depth) shows separately: the folder covers it.
 */
export interface ListItem {
  kind: "task" | "folder";
  /** The task's or the folder's id. */
  id: string;
  /** Its order key (placement rank, or the folder's list rank). */
  key: string;
  title: string;
  task: Task | null;
  folder: Folder | null;
  /** A rank typed on it by an older version (null = its row). */
  userRank: number | null;
  /** The row it shares with other async cards (null = its own). */
  rowId: string | null;
}

/** A task's mode: missing = sync. */
export const modeOf = (task: Task | null | undefined): TaskMode => (task?.mode === "async" ? "async" : "sync");
export const isAsyncTask = (task: Task | null | undefined): boolean => modeOf(task) === "async";

/** The nearest folder on the list that `item` is inside (null = not covered). */
export function coveringFolder(tree: FolderTree, item: { kind: "task"; task: Task } | { kind: "folder"; id: string }): Folder | null {
  let id = item.kind === "task" ? tree.folderOf(item.task) : tree.parentOf(item.id);
  let found: Folder | null = null;
  for (; id !== null; id = tree.parentOf(id)) {
    const f = tree.get(id)!;
    if (f.listRank) found = f; // the outermost one wins
  }
  return found;
}

export function listItems(tasks: readonly Task[], visible: readonly Placement[], folders: readonly Folder[]): ListItem[] {
  const tree = buildFolderTree(folders, tasks);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const items: ListItem[] = [];
  for (const p of visible) {
    const task = byId.get(p.taskId);
    if (!task || coveringFolder(tree, { kind: "task", task })) continue;
    items.push({ kind: "task", id: task.id, key: p.rank, title: task.title, task, folder: null, userRank: p.userRank ?? null, rowId: p.rowId ?? null });
  }
  for (const f of folders) {
    if (!f.listRank || coveringFolder(tree, { kind: "folder", id: f.id })) continue;
    items.push({ kind: "folder", id: f.id, key: f.listRank, title: f.name, task: null, folder: f, userRank: f.listUserRank ?? null, rowId: null });
  }
  return items.sort((a, b) => compareRanked({ id: a.id, rank: a.key }, { id: b.id, rank: b.key }));
}

/**
 * One item of the visible PRIORITY list with its rank: its ROW in the list
 * (`position`, 1 = first row), or a rank an older version let the user type
 * on it (`card`; erased by the next change to the list). ASYNC cards next to
 * each other with the same `rowId` are one row and share its rank; every
 * SYNC card and every folder block is a row of its own.
 */
export interface RankedCard extends ListItem {
  rank: number;
  position: number;
  source: "card" | "position";
}

/** Display order: by rank, then by position. */
export function sortRanked(cards: readonly RankedCard[]): RankedCard[] {
  return [...cards].sort((a, b) => a.rank - b.rank || a.position - b.position);
}

/** True if `b` (right after `a` in list order) is in `a`'s row: two async task cards with the same row id. */
const sameRow = (a: ListItem, b: ListItem): boolean =>
  a.kind === "task" && b.kind === "task" && isAsyncTask(a.task) && isAsyncTask(b.task) && a.rowId !== null && a.rowId === b.rowId;

/** The visible list (queued placements must be left out) as shown. */
export function rankedList(tasks: readonly Task[], visible: readonly Placement[], folders: readonly Folder[]): RankedCard[] {
  const items = listItems(tasks, visible, folders);
  let row = 0;
  const cards = items.map((item, i): RankedCard => {
    if (i === 0 || !sameRow(items[i - 1]!, item)) row++;
    return item.userRank !== null
      ? { ...item, rank: item.userRank, position: row, source: "card" }
      : { ...item, rank: row, position: row, source: "position" };
  });
  return sortRanked(cards);
}

/** The list as shown, cut into ROWS: neighbours with the same rank (async cards sharing a row). */
export function rowsOf<T extends { rank: number }>(cards: readonly T[]): T[][] {
  const rows: T[][] = [];
  for (const c of cards) {
    const last = rows.at(-1);
    if (last && last[0]!.rank === c.rank) last.push(c);
    else rows.push([c]);
  }
  return rows;
}

/** Where a dragged card lands on a row: as a row of its own before or after it, or IN it (async cards only). */
export type RowDrop = { row: number; zone: "before" | "after" | "join" };

/**
 * The drop for a card dragged over row `row`, `frac` (0..1) of the way down
 * it. Only an ASYNC task can join a row, and only a row of async tasks (not
 * the card's own row alone). Otherwise the top half is before, the bottom half after.
 */
export function rowDrop(rows: readonly (readonly RankedCard[])[], dragged: RankedCard, row: number, frac: number): RowDrop | null {
  const target = rows[row];
  if (!target) return null;
  const alone = target.length === 1 && target[0]!.id === dragged.id;
  if (alone) return null;
  const canJoin =
    dragged.kind === "task" &&
    isAsyncTask(dragged.task) &&
    !target.some((c) => c.id === dragged.id) &&
    target.every((c) => c.kind === "task" && isAsyncTask(c.task));
  if (canJoin && frac >= 0.3 && frac <= 0.7) return { row, zone: "join" };
  return { row, zone: frac < 0.5 ? "before" : "after" };
}

/** A list kept for later, from items as shown. */
export function planEntries(cards: readonly RankedCard[]): PlanEntry[] {
  return cards.map((c) => ({
    taskId: c.kind === "task" ? c.id : null,
    title: c.title,
    rank: c.rank,
    folderId: c.kind === "folder" ? c.id : null,
  }));
}

/**
 * Ranks after items were left out of a kept list: items that shared a rank
 * stay tied, every other item takes its position.
 */
export function closeUpRanks<T extends { rank: number }>(items: readonly T[]): T[] {
  const out: T[] = [];
  items.forEach((c, i) => {
    const prev = items[i - 1];
    const rank = prev && prev.rank === c.rank ? out[i - 1]!.rank : i + 1;
    out.push({ ...c, rank });
  });
  return out;
}

/**
 * The PRIORITY screen's two parts: the visible list (as ranked) and the
 * WAITING QUEUE (oldest first: the first one in is the first one out).
 */
export function splitPriority(
  tasks: readonly Task[],
  placements: readonly Placement[],
  folders: readonly Folder[],
): { ranked: RankedCard[]; queue: QueuedTask[] } {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const ranked = rankedList(
    tasks,
    placements.filter((p) => !isQueued(p)),
    folders,
  );
  const queue = placements
    .filter(isQueued)
    .map((p) => ({ task: byId.get(p.taskId), queuedAt: p.queuedAt! }))
    .filter((q): q is QueuedTask => q.task !== undefined)
    .sort((a, b) => a.queuedAt - b.queuedAt || (a.task.id < b.task.id ? -1 : 1));
  return { ranked, queue };
}

/**
 * Titles to tap in the TIMER and the LOG: the visible list (a FOLDER block
 * gives every task inside it, in the TASKS tab's order), then the queue
 * (oldest first), then every other task (newest first). Only the list is
 * ever part of the scoring order.
 */
export function pickOrder(tasks: readonly Task[], placements: readonly Placement[], folders: readonly Folder[]): Task[] {
  const { ranked, queue } = splitPriority(tasks, placements, folders);
  const tree = buildFolderTree(folders, tasks, placements);
  const out: Task[] = [];
  const seen = new Set<string>();
  const add = (t: Task) => {
    if (seen.has(t.id)) return;
    seen.add(t.id);
    out.push(t);
  };
  const walk = (folderId: string) => {
    for (const e of tree.items(folderId)) {
      if (e.kind === "task") add(e.task);
      else walk(e.id);
    }
  };
  for (const c of ranked) {
    if (c.task) add(c.task);
    else walk(c.id);
  }
  for (const q of queue) add(q.task);
  for (const t of [...tasks].sort((a, b) => (a.id < b.id ? 1 : -1))) add(t);
  return out;
}

/**
 * What the confirm icon snapshots: the visible list's titles, best first,
 * their ranks, what each one is (a task, or a FOLDER block), and each
 * task's sync/async mode at that moment (null for a folder block).
 */
export interface ScoringOrder {
  titles: string[];
  ranks: number[];
  taskIds: (string | null)[];
  folderIds: (string | null)[];
  modes: (TaskMode | null)[];
}

export function scoringOrder(cards: readonly RankedCard[]): ScoringOrder {
  return {
    titles: cards.map((c) => c.title),
    ranks: cards.map((c) => c.rank),
    taskIds: cards.map((c) => (c.kind === "task" ? c.id : null)),
    folderIds: cards.map((c) => (c.kind === "folder" ? c.id : null)),
    modes: cards.map((c) => (c.kind === "task" ? modeOf(c.task) : null)),
  };
}

export function visibleOrder(tasks: readonly Task[], placements: readonly Placement[], folders: readonly Folder[]): ScoringOrder {
  return scoringOrder(splitPriority(tasks, placements, folders).ranked);
}

/**
 * True when the confirm icon can be pressed: the visible list is not empty
 * and its order, ranks or items differ from the order in force (whose ranks
 * are positions if it has none: an older snapshot).
 */
export function canConfirm(
  now: { titles: readonly string[]; ranks: readonly number[]; folderIds?: readonly (string | null)[] },
  latest: { titles: readonly string[]; ranks?: readonly number[] | null | undefined; folderIds?: readonly (string | null)[] | null | undefined } | null,
): boolean {
  if (now.titles.length === 0) return false;
  if (!latest) return true;
  if (latest.titles.length !== now.titles.length || latest.titles.some((t, i) => t !== now.titles[i])) return true;
  const ranks = latest.ranks && latest.ranks.length === latest.titles.length ? latest.ranks : latest.titles.map((_, i) => i + 1);
  if (ranks.some((r, i) => r !== now.ranks[i])) return true;
  const folderAt = (ids: readonly (string | null)[] | null | undefined, i: number) => ids?.[i] ?? null;
  return now.titles.some((_, i) => folderAt(now.folderIds, i) !== folderAt(latest.folderIds, i));
}

/** Every order key on the list (task cards, queued ones too, and folder blocks), sorted. */
export function sortedRanks(placements: readonly Placement[], folders: readonly Folder[] = []): string[] {
  return [
    ...placements.map((p) => ({ id: p.taskId, rank: p.rank })),
    ...folders.flatMap((f) => (f.listRank ? [{ id: f.id, rank: f.listRank }] : [])),
  ]
    .sort(compareRanked)
    .map((p) => p.rank);
}

export const pad2 = (n: number) => String(n).padStart(2, "0");
export const toDay = (year: number, month: number, day: number): Day => `${year}-${pad2(month)}-${pad2(day)}`;

export interface CalendarCell {
  day: Day;
  dayOfMonth: number;
  inMonth: boolean;
}

/** Month grid for the LOG calendar: Monday-first weeks, padded with neighbour days. */
export function monthGrid(year: number, month: number): CalendarCell[][] {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const lead = (first.getUTCDay() + 6) % 7; // Monday = 0
  const cells: CalendarCell[] = [];
  const start = Date.UTC(year, month - 1, 1 - lead);
  const total = Math.ceil((lead + daysInMonth(year, month)) / 7) * 7;
  for (let i = 0; i < total; i++) {
    const d = new Date(start + i * 86_400_000);
    cells.push({
      day: toDay(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()),
      dayOfMonth: d.getUTCDate(),
      inMonth: d.getUTCMonth() === month - 1,
    });
  }
  const weeks: CalendarCell[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}

export function totalsByDay(entries: readonly LogEntry[]): Map<Day, number> {
  const m = new Map<Day, number>();
  for (const e of entries) m.set(e.day, (m.get(e.day) ?? 0) + e.seconds);
  return m;
}

export { sumSeconds };

export function shiftMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const idx = year * 12 + (month - 1) + delta;
  return { year: Math.floor(idx / 12), month: (idx % 12) + 1 };
}

/** "Thu, 5 Nov 2026" in the device's locale, without timezone shifts. */
export function formatDayLong(day: Day, locale?: string): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

export function formatMonth(year: number, month: number, locale?: string): string {
  return new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString(locale, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

/**
 * The task cards under the TIMER / LOG bar, filtered by what is typed so far
 * (a trailing ";" ignored; no case). A task matches when its title, its
 * folder's name or its description contains the text. Best first: titles
 * that start with it, then titles with a word that starts with it, then
 * other title matches, then folder or description matches; ties keep the
 * given (priority) order. Nothing typed: every task.
 */
export function filterPicks(tasks: readonly Task[], text: string, folderName: (t: Task) => string | null): Task[] {
  const q = activityKey(text);
  if (!q) return [...tasks];
  const score = (t: Task): number => {
    const title = t.title.toLocaleLowerCase();
    if (title.startsWith(q)) return 0;
    if (title.split(/\s+/).some((w) => w.startsWith(q))) return 1;
    if (title.includes(q)) return 2;
    if ((folderName(t) ?? "").toLocaleLowerCase().includes(q)) return 3;
    if ((t.description ?? "").toLocaleLowerCase().includes(q)) return 4;
    return -1;
  };
  return tasks
    .map((t, i) => ({ t, i, s: score(t) }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => a.s - b.s || a.i - b.i)
    .map((x) => x.t);
}

/**
 * Activities logged before that are not tasks (e.g. "Lunch"), most recent
 * first, that contain what is typed. Nothing typed: none. At most `limit`.
 */
/**
 * Activities hidden from the chips (by name, ignoring case). A hidden name
 * comes back once a log of it is created after it was hidden.
 */
export function hiddenKeys(entries: readonly LogEntry[], hidden: readonly HiddenActivity[]): Set<string> {
  const at = new Map<string, number>();
  for (const h of hidden) {
    const k = activityKey(h.name);
    at.set(k, Math.max(at.get(k) ?? 0, h.hiddenAt));
  }
  for (const e of entries) {
    const k = activityKey(e.taskTitle);
    const h = at.get(k);
    if (h !== undefined && uuidv7Time(e.id) > h) at.delete(k);
  }
  return new Set(at.keys());
}

export interface ActivityStat {
  key: string;
  title: string;
  count: number;
  /** When it was last done (log start; older logs: creation). */
  lastMs: number;
  hidden: boolean;
}

/** Every activity logged before that is not a task, most recently used first. */
export function activityStats(
  entries: readonly LogEntry[],
  tasks: readonly Task[],
  hidden: readonly HiddenActivity[] = [],
): ActivityStat[] {
  const taskKeys = new Set(tasks.map((t) => activityKey(t.title)));
  const hiddenSet = hiddenKeys(entries, hidden);
  const stats = new Map<string, ActivityStat>();
  for (const e of entries) {
    const key = activityKey(e.taskTitle);
    // Older logs with two activities in one ("A;B") can't be logged again as one: no chip.
    if (!key || taskKeys.has(key) || key.includes(";")) continue;
    const t = e.startMs ?? uuidv7Time(e.id);
    const cur = stats.get(key);
    if (!cur) stats.set(key, { key, title: e.taskTitle.trim(), count: 1, lastMs: t, hidden: hiddenSet.has(key) });
    else {
      cur.count++;
      if (t > cur.lastMs) Object.assign(cur, { lastMs: t, title: e.taskTitle.trim() });
    }
  }
  return [...stats.values()].sort((a, b) => b.lastMs - a.lastMs || (a.key < b.key ? -1 : 1));
}

/**
 * Chips for the text typed so far: activities logged before that are not
 * tasks and not hidden, those starting with the text first, then the most
 * recent.
 */
export function pastActivities(
  entries: readonly LogEntry[],
  tasks: readonly Task[],
  text: string,
  limit = 8,
  hidden: readonly HiddenActivity[] = [],
): string[] {
  const q = activityKey(text);
  if (!q) return [];
  const starts = (s: string) => (s.toLocaleLowerCase().startsWith(q) ? 0 : 1);
  return activityStats(entries, tasks, hidden)
    .filter((a) => !a.hidden && a.key.includes(q))
    .sort((a, b) => starts(a.title) - starts(b.title) || b.lastMs - a.lastMs)
    .slice(0, limit)
    .map((x) => x.title);
}

/**
 * May the bar text change from `prev` to `next`? One activity per log:
 * nothing may be ADDED after the ";" (a task title that itself contains
 * ";" is fine when typed exactly). Deleting is always allowed, so text that
 * already breaks the rule (pasted, or an older value) can be fixed with
 * backspace.
 */
export function acceptsTyping(prev: string, next: string, taskTitles: readonly string[]): boolean {
  if (!hasTextAfterSeparator(next)) return true;
  if (taskTitles.some((t) => chipText(t) === next.trim())) return true;
  return next.length < prev.length;
}

/** TIMER chip: the bar becomes exactly `title;` (one activity per log). */
export const chipText = (title: string): string => `${title.trim()};`;
