/**
 * PAST PRIORITY LISTS: which list was in force when, like the LOG shows
 * logs. Built from the same timeline scores use (confirmed lists with the
 * scheduled slots applied), so a period here is exactly what was scored.
 */
import {
  activityKey,
  dayBounds,
  effectiveHistory,
  entriesOrder,
  type Day,
  type PlanEntry,
  type PlanList,
  type PrioritySlot,
  type PrioritySnapshot,
  type TaskMode,
} from "@pm/shared";

/**
 * - confirm:   a list confirmed with ✓ (outside a slot, or during one: then
 *              it lasts until the slot ends);
 * - slot:      a scheduled list, in force from its start;
 * - back:      the list from before a slot, back when it ended;
 * - scheduled: a slot still to come.
 */
export type PeriodKind = "confirm" | "slot" | "back" | "scheduled";

export interface PriorityPeriod {
  key: string;
  kind: PeriodKind;
  fromMs: number;
  /** null: still in force. */
  toMs: number | null;
  titles: readonly string[];
  ranks: readonly number[];
  /** What each title was: a task (its id) or a FOLDER block (its id); null = unknown (older lists). */
  taskIds: readonly (string | null)[] | null;
  folderIds: readonly (string | null)[] | null;
  /** Each task's sync/async mode when confirmed (null: a folder); null = not saved (older lists, scheduled slots). */
  modes: readonly (TaskMode | null)[] | null;
  /** The slot it belongs to (slot, back, scheduled). */
  slotId: string | null;
}

const ranksOf = (titles: readonly string[], ranks: readonly number[] | null | undefined) =>
  ranks && ranks.length === titles.length ? ranks : titles.map((_, i) => i + 1);

/**
 * Every list in force up to `now` (empty lists, when none was, are left out),
 * then every slot still to come. Oldest first.
 */
export function priorityPeriods(
  history: readonly PrioritySnapshot[],
  slots: readonly PrioritySlot[],
  now: number,
): PriorityPeriod[] {
  const slotIds = new Set(slots.map((s) => s.id));
  const timeline = effectiveHistory(history, slots);
  // The slot whose end each "back" event is (events without an id are slot ends).
  const endOf = (at: number) => slots.find((s) => s.endMs === at) ?? slots.find((s) => s.startMs < at && at <= s.endMs);
  const out: PriorityPeriod[] = [];
  const past = timeline.filter((e) => e.at <= now);
  past.forEach((e, i) => {
    if (e.titles.length === 0) return;
    const next = timeline[i + 1];
    const kind: PeriodKind = e.id && slotIds.has(e.id) ? "slot" : e.id ? "confirm" : "back";
    out.push({
      key: `${e.id ?? "back"}:${e.at}`,
      kind,
      fromMs: e.at,
      toMs: next && next.at <= now ? next.at : null,
      titles: e.titles,
      ranks: ranksOf(e.titles, e.ranks),
      taskIds: e.taskIds ?? null,
      folderIds: e.folderIds ?? null,
      modes: e.modes ?? null,
      slotId: kind === "slot" ? e.id! : kind === "back" ? (endOf(e.at)?.id ?? null) : null,
    });
  });
  for (const s of slots) {
    if (s.startMs <= now) continue;
    out.push({
      key: `scheduled:${s.id}`,
      kind: "scheduled",
      fromMs: s.startMs,
      toMs: s.endMs,
      ...entriesOrder(s.list.entries),
      modes: null,
      slotId: s.id,
    });
  }
  return out.sort((a, b) => a.fromMs - b.fromMs || (a.kind === "scheduled" ? 1 : 0) - (b.kind === "scheduled" ? 1 : 0));
}

/** A period cut to one day, like a log that crosses midnight. */
export interface DayPeriod {
  period: PriorityPeriod;
  /** Within the day. */
  start: number;
  end: number;
  /** It goes on past the day's end, or began before its start. */
  cutStart: boolean;
  cutEnd: boolean;
}

/** The periods of `day` (cut at midnight), oldest first. A period still in force runs to `now`. */
export function periodsForDay(periods: readonly PriorityPeriod[], day: Day, now: number): DayPeriod[] {
  const { start, end } = dayBounds(day);
  const out: DayPeriod[] = [];
  for (const p of periods) {
    const to = p.toMs ?? Math.max(now, p.fromMs);
    if (to <= start || p.fromMs >= end) continue;
    const s = Math.max(p.fromMs, start);
    const e = Math.min(to, end);
    if (e <= s && !(p.toMs === null && p.fromMs < end)) continue;
    out.push({ period: p, start: s, end: Math.max(e, s), cutStart: p.fromMs < start, cutEnd: to > end });
  }
  return out;
}

interface TaskLike {
  id: string;
  title: string;
}

/**
 * A past list (a snapshot: titles, ranks and, from newer versions, what
 * each title was) as a list to restore or schedule. A task or FOLDER block
 * that still exists is taken as it is; an older snapshot's titles go to a
 * task with that title today (each task once). Deleted ones drop out; the
 * ranks below close up (ties kept).
 */
export function snapshotList(
  s: { titles: readonly string[]; ranks?: readonly number[] | null | undefined; taskIds?: readonly (string | null)[] | null | undefined; folderIds?: readonly (string | null)[] | null | undefined },
  tasks: readonly TaskLike[],
  folders: readonly { id: string; name: string }[],
  savedAt: number,
): PlanList {
  const ranks = ranksOf(s.titles, s.ranks);
  const taskById = new Map(tasks.map((t) => [t.id, t]));
  const folderById = new Map(folders.map((f) => [f.id, f]));
  const byTitle = new Map<string, TaskLike[]>();
  for (const t of tasks) {
    const k = activityKey(t.title);
    byTitle.set(k, [...(byTitle.get(k) ?? []), t]);
  }
  const used = new Set<string>();
  const found: PlanEntry[] = [];
  s.titles.forEach((title, i) => {
    const rank = ranks[i]!;
    const folderId = s.folderIds?.[i] ?? null;
    if (folderId) {
      const f = folderById.get(folderId);
      if (f) found.push({ taskId: null, title: f.name, rank, folderId: f.id });
      return;
    }
    const taskId = s.taskIds?.[i] ?? null;
    const task = taskId ? taskById.get(taskId) : s.taskIds ? undefined : (byTitle.get(activityKey(title)) ?? []).find((t) => !used.has(t.id));
    if (!task || used.has(task.id)) return;
    used.add(task.id);
    found.push({ taskId: task.id, title: task.title, rank, folderId: null });
  });
  return { savedAt, entries: closeUpRanks(found) };
}

/** Ranks after items were left out: items that shared a rank stay tied, every other item takes its position. */
function closeUpRanks<T extends { rank: number }>(items: readonly T[]): T[] {
  const out: T[] = [];
  items.forEach((c, i) => {
    const prev = items[i - 1];
    out.push({ ...c, rank: prev && prev.rank === c.rank ? out[i - 1]!.rank : i + 1 });
  });
  return out;
}

/** The list a period showed, with ids: a slot's own list when there is one, else from the snapshot. */
export function periodList(
  p: PriorityPeriod,
  slots: readonly PrioritySlot[],
  tasks: readonly TaskLike[],
  folders: readonly { id: string; name: string }[],
): PlanList {
  const slot = p.slotId ? slots.find((s) => s.id === p.slotId) : undefined;
  if (slot && (p.kind === "slot" || p.kind === "scheduled")) {
    const same =
      slot.list.entries.length === p.titles.length && slot.list.entries.every((e, i) => e.title === p.titles[i]);
    if (same) return slot.list;
  }
  if (slot?.restore && p.kind === "back") return slot.restore;
  return snapshotList(p, tasks, folders, p.fromMs);
}
