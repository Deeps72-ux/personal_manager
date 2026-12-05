/**
 * The 3 synced record types, as devices and the server exchange them.
 *
 * `userId` is deliberately ABSENT: the server always takes the user from the
 * login token, never from the payload, so a device cannot even express
 * "write into someone else's data".
 *
 * Optional fields are `null` (not missing) so JSON round-trips are explicit.
 */
import { z } from "zod";
import { DAY_SECONDS, isValidDay } from "./day.ts";
import { isUuidV7 } from "./ids.ts";
import { isValidRank } from "./rank.ts";
import { FlowFollowSchema, FlowSchema } from "./flow.ts";

export const LIMITS = {
  titleMax: 200,
  descriptionMax: 5000,
} as const;

/** Highest rank a card or folder can be given in PRIORITY. */
export const MAX_PRIORITY_RANK = 2000;

export const IdSchema = z.string().refine(isUuidV7, "must be a UUIDv7");
export const DaySchema = z.string().refine(isValidDay, "must be a real date YYYY-MM-DD");
export const RankSchema = z.string().refine(isValidRank, "must be a fractional-index key");

const Title = z.string().trim().min(1, "title is required").max(LIMITS.titleMax);

/**
 * How a task is worked on. SYNC: it needs your full attention, so every
 * switch into it costs focus. ASYNC: it runs alongside (waiting, background),
 * so only how many DIFFERENT async tasks you touch counts. Missing = sync.
 */
export const TaskModeSchema = z.enum(["sync", "async"]);
export type TaskMode = z.infer<typeof TaskModeSchema>;

/** The longest reason that can be given for a deviation. */
export const REASON_MAX = 1000;
export const ReasonSchema = z.string().trim().min(1, "type a reason").max(REASON_MAX);
const Description = z.string().max(LIMITS.descriptionMax).nullable();

const EpochMs = z.int().min(0).max(2 ** 48 - 1);

/** The most diary entries one task can hold. */
export const NOTES_MAX = 2000;

/**
 * One DIARY entry of a task (its Notes view): free text, with when it was
 * written (`atMs`) and last edited (`editedMs`, missing = never).
 */
export const TaskNoteSchema = z.strictObject({
  id: IdSchema,
  atMs: EpochMs,
  text: z.string().trim().min(1, "type something").max(LIMITS.descriptionMax),
  editedMs: EpochMs.nullish(),
});
export type TaskNote = z.infer<typeof TaskNoteSchema>;

/**
 * `folderId` / `folderRank`: where the task sits in the TASKS tab (a folder,
 * null = top level) and its manual order there. `folderTop`: it sits in the
 * folder's "recent" area, above the sub-folders (new and moved-in tasks do,
 * until dragged out). They only shape the TASKS tab: every other screen
 * ignores them, except that cards show the name of the task's folder.
 * Missing/null rank = a task from an older version, ordered by its priority
 * rank until it is moved.
 * `flow`: the task's FLOWCHART (its steps); `follow`: where the user is when
 * following it step by step. Missing/null = none / at the start.
 * `mode`: sync or async (see TaskModeSchema). Missing/null = sync.
 * `reasonLogId`: this card is a REMINDER to give the reason for the
 * deviation of that log; it goes away once the reason is saved.
 * `deletedAt`: SOFT-DELETED then (epoch ms): hidden everywhere, still
 * reachable from the logs that link to it, and restorable. Missing/null =
 * live. `notes`: its DIARY entries, oldest first. Missing/null = none.
 */
export const TaskSchema = z.strictObject({
  id: IdSchema,
  title: Title,
  description: Description,
  dueDate: DaySchema.nullable(),
  folderId: IdSchema.nullish(),
  folderRank: RankSchema.nullish(),
  folderTop: z.boolean().nullish(),
  flow: FlowSchema.nullish(),
  follow: FlowFollowSchema.nullish(),
  mode: TaskModeSchema.nullish(),
  reasonLogId: IdSchema.nullish(),
  deletedAt: EpochMs.nullish(),
  notes: z.array(TaskNoteSchema).max(NOTES_MAX).nullish(),
});
export type Task = z.infer<typeof TaskSchema>;

/**
 * A FOLDER in the TASKS tab. Folders nest (`parentId`, null = top level) and
 * have a manual order among their siblings (`rank`). They group tasks for
 * browsing only: they never change how tasks behave anywhere else.
 * A folder whose parent no longer exists (deleted on another device) shows
 * at the top level. `top`: it sits in its parent's "recent" area, mixed with
 * recent tasks and above the other folders (new and moved-in folders do,
 * until dragged out).
 *
 * `listRank`: the folder is ON THE PRIORITY LIST as one block, at this order
 * key (the same key space as placements' `rank`, so blocks and task cards
 * interleave). Missing/null = not on the list. `listUserRank`: a rank typed
 * on the block (ties allowed); missing/null = its position. While a folder
 * is on the list, nothing inside it is shown on the list separately.
 * `priority`: a rank older versions gave from the TASKS tab; ignored.
 * `deletedAt`: SOFT-DELETED then (epoch ms); missing/null = live.
 */
export const FolderSchema = z.strictObject({
  id: IdSchema,
  name: Title,
  parentId: IdSchema.nullable(),
  rank: RankSchema,
  top: z.boolean().nullish(),
  priority: z.int().min(1).max(MAX_PRIORITY_RANK).nullish(),
  listRank: RankSchema.nullish(),
  listUserRank: z.int().min(1).max(MAX_PRIORITY_RANK).nullish(),
  deletedAt: EpochMs.nullish(),
});
export type Folder = z.infer<typeof FolderSchema>;

/**
 * Where a task sits in the PRIORITY list (separate from Task: SRP). A task
 * with no placement is not on the list (nor in the queue): it is only in
 * the TASKS tab until added with "Add to list now".
 * `queuedAt`: when the task was dropped into the WAITING QUEUE (epoch ms).
 * A queued task leaves the visible priority list but keeps its rank. The
 * queue is never part of the scoring order. Missing/null = not queued.
 * `userRank`: a rank the user typed on the card (ties allowed). Missing/null
 * = its position in the list. Erased by any drag, queueing or new task.
 * `ownRank`: the card left its ranked folder's group (dragged out of it):
 * its own rank (typed, else its position) wins over the folder's, until it
 * is dragged back among that folder's cards. Missing/null = false.
 * `rowId`: ASYNC tasks can share one ROW (one rank) of the list: the cards
 * next to each other in list order with the same `rowId` are one row.
 * Missing/null = a row of its own (every SYNC task is always alone).
 */
export const PlacementSchema = z.strictObject({
  taskId: IdSchema,
  rank: RankSchema,
  queuedAt: EpochMs.nullish(),
  userRank: z.int().min(1).max(MAX_PRIORITY_RANK).nullish(),
  ownRank: z.boolean().nullish(),
  rowId: IdSchema.nullish(),
});
export type Placement = z.infer<typeof PlacementSchema>;

/** FOCUS / DEVIATION in percent. Missing or null = not scored (manual or older logs). */
const Percent = z.number().min(0).max(100).nullish();

/** Who made a log: the TIMER (✓) or a manual entry in the LOG calendar. */
export const LogSourceSchema = z.enum(["timer", "manual"]);
export type LogSource = z.infer<typeof LogSourceSchema>;

/**
 * One LOG row. Holds a COPY of the task title (and description), frozen
 * when logged: deleting or renaming a task never touches past logs.
 * `taskIds`: LIVE links to the task(s) it was logged for (two tasks with the
 * same title: both), so the log can open them even after a rename or a
 * (soft) delete. Missing/null = an older log: not linked.
 *
 * `startMs` + `seconds` place the log on the clock: it covers
 * [startMs, startMs + seconds·1000). Logs from older versions have no
 * `startMs` (and no `source`).
 *
 * `focus` / `deviation` are the scores older versions stored on TIMER ✓.
 * New logs leave them null: deviation is worked out from the priority
 * history, focus per clock hour.
 *
 * `mode`: the task's mode (sync / async) WHEN IT WAS LOGGED, frozen: turning
 * the task async later never changes the focus of past hours. Missing/null
 * = sync. `reason`: why the log deviated from the priority order (typed
 * after logging). Missing/null = none given.
 */
export const LogEntrySchema = z.strictObject({
  id: IdSchema,
  day: DaySchema,
  seconds: z.int().min(1).max(DAY_SECONDS),
  taskTitle: Title,
  focus: Percent,
  deviation: Percent,
  startMs: EpochMs.nullish(),
  source: LogSourceSchema.nullish(),
  mode: TaskModeSchema.nullish(),
  reason: ReasonSchema.nullish(),
  taskIds: z.array(IdSchema).max(50).nullish(),
  taskDescription: z.string().max(LIMITS.descriptionMax).nullish(),
});
export type LogEntry = z.infer<typeof LogEntrySchema>;

/** Field-level patch for a task: only the fields that changed. */
export const TaskPatchSchema = z
  .strictObject({
    title: Title.optional(),
    description: Description.optional(),
    dueDate: DaySchema.nullable().optional(),
  })
  .refine((p) => Object.keys(p).length > 0, "patch must change at least one field");
export type TaskPatch = z.infer<typeof TaskPatchSchema>;

/**
 * PRIORITY HISTORY: the scoring order (titles, best first) from `at` until
 * the next snapshot. Append-only, synced, never edited: a log is scored
 * against the order(s) in force while it ran.
 *
 * `confirmed`: true when the user pressed the confirm icon (the visible list
 * only, never the queue). Missing/null = a LEGACY snapshot that older
 * versions took on every change; those never count (see `scoringHistory`).
 *
 * `ranks`: the rank of each title (same order, ties allowed). Missing/null
 * = an older snapshot: each title's rank is its position.
 *
 * `taskIds` / `folderIds`: what each title was (same order): a task card
 * (its task id) or a FOLDER block (its folder id; a log of any task inside
 * that folder counts as its rank). Missing/null = an older snapshot: every
 * title is a task, matched by title.
 *
 * `modes`: each task's sync/async mode when the list was confirmed, FROZEN
 * like a log's (null for a folder block). Missing/null = an older snapshot:
 * tasks sharing a rank were an async row; a task alone is unknown.
 */
export const PrioritySnapshotSchema = z
  .strictObject({
    id: IdSchema,
    at: EpochMs,
    titles: z.array(Title).max(2000),
    confirmed: z.boolean().nullish(),
    ranks: z.array(z.int().min(1).max(MAX_PRIORITY_RANK)).max(2000).nullish(),
    taskIds: z.array(IdSchema.nullable()).max(2000).nullish(),
    folderIds: z.array(IdSchema.nullable()).max(2000).nullish(),
    modes: z.array(TaskModeSchema.nullable()).max(2000).nullish(),
  })
  .refine((s) => !s.ranks || s.ranks.length === s.titles.length, "ranks must match titles")
  .refine((s) => !s.taskIds || s.taskIds.length === s.titles.length, "taskIds must match titles")
  .refine((s) => !s.folderIds || s.folderIds.length === s.titles.length, "folderIds must match titles")
  .refine((s) => !s.modes || s.modes.length === s.titles.length, "modes must match titles");
export type PrioritySnapshot = z.infer<typeof PrioritySnapshotSchema>;

/**
 * One item of a list kept for later (a SCHEDULED slot, or the list to go
 * back to when a slot ends): a task card (`taskId`) or a FOLDER block
 * (`taskId` null, `folderId` = the folder). Older lists may have both: a
 * task card that carried its folder's rank; it counts as the task card.
 */
export const PlanEntrySchema = z
  .strictObject({
    taskId: IdSchema.nullable(),
    title: Title,
    rank: z.int().min(1).max(MAX_PRIORITY_RANK),
    folderId: IdSchema.nullable(),
  })
  .refine((e) => e.taskId !== null || e.folderId !== null, "an entry is a task or a folder");
export type PlanEntry = z.infer<typeof PlanEntrySchema>;

/** A list kept for later: its cards best first, and when it was taken (tasks made after it go on top). */
export const PlanListSchema = z.strictObject({
  savedAt: EpochMs,
  entries: z.array(PlanEntrySchema).max(2000),
});
export type PlanList = z.infer<typeof PlanListSchema>;

/**
 * A SCHEDULED priority list: from `startMs` to `endMs` (future when made;
 * slots never overlap) this list is the one in force. `list` is frozen when
 * saved (folder ranks included). At the start, a device makes it the
 * visible list and confirms it (a snapshot with the slot's id); `restore`
 * is the visible list it replaced, put back at the end (`restored` = done).
 */
export const PrioritySlotSchema = z
  .strictObject({
    id: IdSchema,
    startMs: EpochMs,
    endMs: EpochMs,
    list: PlanListSchema,
    restore: PlanListSchema.nullish(),
    restored: z.boolean().nullish(),
  })
  .refine((s) => s.endMs > s.startMs, "a slot must end after it starts");
export type PrioritySlot = z.infer<typeof PrioritySlotSchema>;

/**
 * A past activity the user removed from the suggestion chips under the
 * TIMER / LOG bar. Logs keep their names; only the chip is hidden. Matched
 * by name ignoring case; a log of that name created after `hiddenAt`
 * brings the chip back.
 */
export const HiddenActivitySchema = z.strictObject({
  id: IdSchema,
  name: Title,
  hiddenAt: EpochMs,
});
export type HiddenActivity = z.infer<typeof HiddenActivitySchema>;
