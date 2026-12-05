import type { TaskMode } from "./entities.ts";

/**
 * FOCUS and DEVIATION of one TIMER log, both in percent (0–100).
 * Pure functions: computed once, when ✓ is pressed, then stored on the log.
 *
 *   F = 100 / k                              k = distinct activities logged
 *
 *   D = 100 · ((m − 1) + φ) / (n + 1)
 *   φ = 1 − ∏_{ℓ ∈ L∖{ℓ*}} (1 − r_ℓ / (n + 2))
 *
 *   n  = tasks in the priority list
 *   r_ℓ = rank of activity ℓ (1 = top); not in the list → n + 1
 *   m  = best (smallest) rank logged, ℓ* = that activity
 *   φ ∈ [0, 1): penalty for every other activity, never crossing into the next band
 *
 * Order guaranteed: {A} = 0 < {A, …} < {B} < {B, …} < {C} < …
 */

/** Activities typed in the TIMER bar: split on ";", trimmed, empties and repeats dropped. */
export function splitActivities(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(";")) {
    const a = raw.trim();
    const key = a.toLocaleLowerCase();
    if (!a || seen.has(key)) continue;
    seen.add(key);
    out.push(a);
  }
  return out;
}

/** F = 100 / k. Null when nothing was logged. */
export function focusPercent(activities: readonly string[]): number | null {
  return activities.length === 0 ? null : 100 / activities.length;
}

/**
 * D in percent. `priorityTitles` is the priority list top-first.
 * Null when nothing was logged or the priority list is empty (no reference).
 */
export function deviationPercent(activities: readonly string[], priorityTitles: readonly string[]): number | null {
  const n = priorityTitles.length;
  if (activities.length === 0 || n === 0) return null;

  const rankOf = new Map<string, number>();
  priorityTitles.forEach((t, i) => {
    const key = t.trim().toLocaleLowerCase();
    if (!rankOf.has(key)) rankOf.set(key, i + 1);
  });
  const ranks = activities.map((a) => rankOf.get(a.trim().toLocaleLowerCase()) ?? n + 1).sort((a, b) => a - b);

  const m = ranks[0]!;
  const phi = 1 - ranks.slice(1).reduce((p, r) => p * (1 - r / (n + 2)), 1);
  return (100 * (m - 1 + phi)) / (n + 1);
}

// ───────────── one activity per log ─────────────

export type ActivityResult = { ok: true; activity: string } | { ok: false; error: string };

export const ONE_ACTIVITY_ERROR = "One activity per log: nothing can come after ';'";

/** True if `text` has something other than spaces after a ";" (a second activity). */
export function hasTextAfterSeparator(text: string): boolean {
  const at = text.indexOf(";");
  return at !== -1 && text.slice(at + 1).trim() !== "";
}

/**
 * A log holds exactly ONE activity, written `Activity;`. The closing ";" is
 * added if missing; anything after it is refused. A task title that itself
 * contains ";" (made before this rule) is accepted when typed exactly.
 */
export function parseActivity(text: string, knownTitles: readonly string[] = []): ActivityResult {
  let a = text.trim();
  if (a.endsWith(";")) a = a.slice(0, -1).trim();
  if (!a) return { ok: false, error: "Type what you did" };
  if (a.includes(";") && !knownTitles.some((t) => t.trim() === a)) return { ok: false, error: ONE_ACTIVITY_ERROR };
  return { ok: true, activity: a };
}

/** How a title is matched against the priority list. */
export const activityKey = (title: string): string => {
  let t = title.trim();
  if (t.endsWith(";")) t = t.slice(0, -1).trim();
  return t.toLocaleLowerCase();
};

// ───────────── deviation from the priority history ─────────────

/**
 * The folders an activity is inside: the folders (and all their parents) of
 * the tasks with that title, as the TASKS tab is now. A FOLDER block on the
 * list counts for every task inside it.
 */
export type FoldersOf = (activity: string) => ReadonlySet<string>;

/**
 * Where `activity` is in a list: the first item it matches (lists are best
 * first): a title equal to it, or a FOLDER block (`folderIds`) it is inside
 * (`foldersOf`). -1 = not listed.
 */
export function matchIndex(
  activity: string,
  titles: readonly string[],
  folderIds?: readonly (string | null)[] | null,
  foldersOf?: FoldersOf,
): number {
  const key = activityKey(activity);
  const inside = folderIds && foldersOf ? foldersOf(activity) : null;
  return titles.findIndex((t, i) => {
    const f = folderIds?.[i] ?? null;
    if (f !== null) return !!inside?.has(f) || activityKey(t) === key;
    return activityKey(t) === key;
  });
}

/**
 * D of one activity against one list: 100·(m − 1)/(n + 1). Ranks can tie:
 * `n` = number of DIFFERENT ranks in the list and `m` = the step of the
 * activity's rank among them (1 = best; gaps don't count, so ranks 1, 1, 4
 * are steps 1, 1, 2). Not listed → m = n + 1. `ranks` missing (older
 * snapshots) = every title's rank is its position. A task inside a FOLDER
 * block (`folderIds`, `foldersOf`) takes the block's rank. Null if the list
 * is empty.
 */
export function rankDeviation(
  activity: string,
  titles: readonly string[],
  ranks?: readonly number[] | null,
  folderIds?: readonly (string | null)[] | null,
  foldersOf?: FoldersOf,
): number | null {
  if (titles.length === 0) return null;
  const rankOf = (i: number) => (ranks && ranks.length === titles.length ? ranks[i]! : i + 1);
  const steps = [...new Set(titles.map((_, i) => rankOf(i)))].sort((a, b) => a - b);
  const n = steps.length;
  const i = matchIndex(activity, titles, folderIds, foldersOf);
  const m = i === -1 ? n + 1 : steps.indexOf(rankOf(i)) + 1;
  return (100 * (m - 1)) / (n + 1);
}

/** Every title sharing the best rank, comma-separated (null if the list is empty). */
export function topTitles(titles: readonly string[], ranks?: readonly number[] | null): string | null {
  if (titles.length === 0) return null;
  if (!ranks || ranks.length !== titles.length) return titles[0]!;
  const best = Math.min(...ranks);
  return titles.filter((_, i) => ranks[i] === best).join(", ");
}

export interface PriorityAt {
  id?: string;
  at: number;
  titles: readonly string[];
  ranks?: readonly number[] | null | undefined;
  confirmed?: boolean | null | undefined;
  taskIds?: readonly (string | null)[] | null | undefined;
  folderIds?: readonly (string | null)[] | null | undefined;
  modes?: readonly (TaskMode | null)[] | null | undefined;
}

/**
 * The snapshots scores are taken against, sorted by time: the CONFIRMED ones
 * only. Snapshots taken automatically by older versions (on every drag, never
 * confirmed; possibly still sent by a device not updated yet) never count:
 * time before the first confirm is not scored.
 */
export function scoringHistory<T extends PriorityAt>(history: readonly T[]): T[] {
  return history.filter((s) => s.confirmed === true).sort((a, b) => a.at - b.at);
}

/** What `effectiveHistory` needs of a SCHEDULED slot. */
export interface SlotAt {
  id: string;
  startMs: number;
  endMs: number;
  list: { entries: readonly { title: string; rank: number; taskId?: string | null; folderId?: string | null }[] };
}

/** A kept list's items as a snapshot's parallel arrays (a FOLDER block has no task id). */
export function entriesOrder(entries: readonly { title: string; rank: number; taskId?: string | null; folderId?: string | null }[]) {
  return {
    titles: entries.map((e) => e.title),
    ranks: entries.map((e) => e.rank),
    taskIds: entries.map((e) => e.taskId ?? null),
    folderIds: entries.map((e) => (e.taskId ? null : (e.folderId ?? null))),
  };
}

/**
 * The confirmed orders in force over time, with SCHEDULED slots applied, as
 * a list of confirmed snapshots (each one in force until the next):
 *   - from a slot's start: its list (the snapshot a device confirmed with
 *     the slot's id, else the list as scheduled), then any ✓ pressed during
 *     the slot, for the rest of it;
 *   - at its end: the order in force just before it started comes back (an
 *     empty list, scoring nothing, if there was none). A ✓ pressed during a
 *     slot never outlives it.
 * Slots that overlap (made apart on two devices) end where the next starts.
 */
export function effectiveHistory(history: readonly PriorityAt[], slots: readonly SlotAt[]): PriorityAt[] {
  const confirmed = scoringHistory(history);
  if (slots.length === 0) return confirmed;
  const sorted = [...slots].sort((a, b) => a.startMs - b.startMs || (a.id < b.id ? -1 : 1));
  const spans = sorted
    .map((s, k) => ({ slot: s, start: s.startMs, end: Math.min(s.endMs, sorted[k + 1]?.startMs ?? Infinity) }))
    .filter((x) => x.end > x.start);
  const ids = new Set(slots.map((s) => s.id));
  const spanAt = (t: number) => spans.find((x) => x.start <= t && t < x.end);
  const outside = confirmed.filter((s) => !(s.id && ids.has(s.id)) && !spanAt(s.at));
  const events: { e: PriorityAt; order: number }[] = outside.map((e) => ({ e, order: 1 }));
  for (const x of spans) {
    const base = confirmed.find((s) => s.id === x.slot.id);
    const list = base ?? entriesOrder(x.slot.list.entries);
    events.push({
      e: {
        id: x.slot.id,
        at: x.start,
        titles: list.titles,
        ranks: list.ranks ?? null,
        taskIds: list.taskIds ?? null,
        folderIds: list.folderIds ?? null,
        modes: base?.modes ?? null,
        confirmed: true,
      },
      order: 1,
    });
    for (const s of confirmed) {
      if (s.id && ids.has(s.id)) continue;
      if (spanAt(s.at) === x && s.at >= x.start) events.push({ e: s, order: 2 });
    }
    if (x.end === Infinity) continue;
    const before = outside.filter((s) => s.at < x.start).at(-1);
    events.push({
      e: {
        at: x.end,
        titles: before?.titles ?? [],
        ranks: before?.ranks ?? null,
        taskIds: before?.taskIds ?? null,
        folderIds: before?.folderIds ?? null,
        modes: before?.modes ?? null,
        confirmed: true,
      },
      order: 0,
    });
  }
  return events.sort((a, b) => a.e.at - b.e.at || a.order - b.order).map((x) => x.e);
}

/** The order in force at `t` in an `effectiveHistory` (null: none, or an empty one). */
export function inForceAt<T extends PriorityAt>(timeline: readonly T[], t: number): T | null {
  let out: T | null = null;
  for (const s of timeline) if (s.at <= t) out = s;
  return out && out.titles.length > 0 ? out : null;
}

/** The latest confirmed snapshot, if any. */
export function latestConfirmed<T extends PriorityAt>(history: readonly T[]): T | null {
  let out: T | null = null;
  for (const s of history) if (s.confirmed === true && (!out || s.at >= out.at)) out = s;
  return out;
}

/**
 * One part of a log scored against ONE snapshot. `top`: that snapshot's #1
 * task(s) (all tied ones, comma-separated); `deviation`: the activity's D against it. Both null when no
 * snapshot was in force (before the first one ever).
 */
export interface DeviationSlice {
  start: number;
  end: number;
  top: string | null;
  deviation: number | null;
}

/**
 * Cut [startMs, endMs) wherever the scoring snapshot changed, and score each
 * part on its own (no average over the whole log). `history` is the raw
 * PRIORITY HISTORY; `scoringHistory` is applied here. Neighbouring parts with
 * the same #1 task and the same score are joined.
 */
export function deviationSlices(
  activity: string,
  startMs: number,
  endMs: number,
  history: readonly PriorityAt[],
  foldersOf?: FoldersOf,
): DeviationSlice[] {
  if (endMs <= startMs) return [];
  const h = scoringHistory(history);
  const out: DeviationSlice[] = [];
  const push = (s: DeviationSlice) => {
    if (s.end <= s.start) return;
    const last = out.at(-1);
    if (last && last.end === s.start && last.top === s.top && last.deviation === s.deviation) last.end = s.end;
    else out.push(s);
  };
  const firstAt = h[0]?.at ?? Infinity;
  push({ start: startMs, end: Math.min(endMs, firstAt), top: null, deviation: null });
  for (let k = 0; k < h.length; k++) {
    const from = Math.max(startMs, h[k]!.at);
    const to = Math.min(endMs, h[k + 1]?.at ?? Infinity);
    if (to <= from) continue;
    const { titles, ranks, folderIds } = h[k]!;
    push({ start: from, end: to, top: topTitles(titles, ranks), deviation: rankDeviation(activity, titles, ranks, folderIds, foldersOf) });
  }
  return out;
}

// ───────────── focus: the COUNT of a time window ─────────────

/**
 * One stretch of a focus window, in time order: an activity (`key`, with the
 * mode it was LOGGED with) or an unlogged gap (`key` null). Neighbouring
 * stretches of the same activity are one stretch.
 */
export interface FocusRun {
  key: string | null;
  mode: TaskMode;
}

/**
 * COUNT of a window (at least 1 whenever anything was logged):
 *   + 1 for every stretch of a SYNC activity (so A, B, A = 3),
 *   + 1 for every DIFFERENT ASYNC activity (A, B, A = 2, however often you go back),
 *   + 1 for every unlogged gap.
 */
export function focusCount(runs: readonly FocusRun[]): number {
  const merged: FocusRun[] = [];
  for (const r of runs) {
    const last = merged.at(-1);
    if (last && last.key === r.key && last.mode === r.mode) continue;
    merged.push(r);
  }
  const asyncKeys = new Set<string>();
  let count = 0;
  for (const r of merged) {
    if (r.key !== null && r.mode === "async") asyncKeys.add(r.key);
    else count++;
  }
  return count + asyncKeys.size;
}

/** FOCUS in percent from a window's COUNT: 100 / count (count 1 = 100%). */
export const focusFromCount = (count: number): number => 100 / Math.max(1, count);

/** Older name: FOCUS from the switches of a window of sync work (count = switches + 1). */
export const hourFocus = (switches: number): number => focusFromCount(switches + 1);

/** "33.3%" — one decimal, trailing ".0" dropped. */
export function formatPercent(value: number): string {
  const s = (Math.round(value * 10) / 10).toFixed(1);
  return `${s.endsWith(".0") ? s.slice(0, -2) : s}%`;
}
