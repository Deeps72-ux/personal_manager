/**
 * The sync protocol between a device and the server (design Step 4).
 *
 *   device ──POST /sync/push { changes }──► server   (outbox → server)
 *   device ──GET  /sync/pull?cursor=N────► server   (what changed after N?)
 *   server ──SSE  /sync/events ──────────► device   ("something changed")
 *
 * Every change is intent-based (one per use case) and safe to resend:
 * creates use client UUIDs, patches set values, deletes are deletes.
 */
import { z } from "zod";
import {
  DaySchema,
  FolderSchema,
  HiddenActivitySchema,
  IdSchema,
  LogEntrySchema,
  MAX_PRIORITY_RANK,
  PlacementSchema,
  PrioritySlotSchema,
  PrioritySnapshotSchema,
  RankSchema,
  ReasonSchema,
  TaskModeSchema,
  TaskNoteSchema,
  TaskPatchSchema,
  TaskSchema,
} from "./entities.ts";
import { FlowFollowSchema, FlowSchema } from "./flow.ts";

export const SYNC_LIMITS = {
  /** Max changes in one push request. */
  maxPushChanges: 500,
  /** Max change_log rows returned by one pull page. */
  maxPullChanges: 1000,
  /** change_log rows older than this are cleaned up on the server. */
  changeLogRetentionDays: 30,
} as const;

// ───────────── outbox changes (device → server) ─────────────

const base = { changeId: IdSchema };

export const ChangeSchema = z.discriminatedUnion("op", [
  /** New task; with `rank` (older versions) also its placement. New tasks are not on the priority list. */
  z.strictObject({ ...base, op: z.literal("createTask"), task: TaskSchema, rank: RankSchema.nullish() }),
  /** Put a task on the PRIORITY list at `rank` (out of the queue, no typed rank). */
  z.strictObject({ ...base, op: z.literal("addTaskToList"), taskId: IdSchema, rank: RankSchema }),
  /** Take a task off the PRIORITY list (and out of the queue): its placement is deleted. */
  z.strictObject({ ...base, op: z.literal("removeFromList"), taskId: IdSchema }),
  /** Put a folder on the PRIORITY list as one block at `rank`, or move it there. */
  z.strictObject({ ...base, op: z.literal("setFolderListRank"), folderId: IdSchema, rank: RankSchema.nullable() }),
  /** A rank typed on a folder block (null = back to its position). */
  z.strictObject({ ...base, op: z.literal("setFolderUserRank"), folderId: IdSchema, userRank: z.int().min(1).max(MAX_PRIORITY_RANK).nullable() }),
  /** Field-level patch: only changed fields travel, so edits merge. */
  z.strictObject({ ...base, op: z.literal("updateTask"), taskId: IdSchema, patch: TaskPatchSchema }),
  /** Replace a task's FLOWCHART (null = none). The latest save wins. */
  z.strictObject({ ...base, op: z.literal("setTaskFlow"), taskId: IdSchema, flow: FlowSchema.nullable() }),
  /** Where the user is when following a task's flowchart (null = at the start). */
  z.strictObject({ ...base, op: z.literal("setTaskFollow"), taskId: IdSchema, follow: FlowFollowSchema.nullable() }),
  /** Hard delete of task + placement, no trace (reminder cards; older versions). Logs are untouched. */
  z.strictObject({ ...base, op: z.literal("deleteTask"), taskId: IdSchema }),
  /** SOFT delete (`deletedAt`, it also leaves the PRIORITY list) or restore (null). */
  z.strictObject({ ...base, op: z.literal("setTaskDeleted"), taskId: IdSchema, deletedAt: z.int().min(0).nullable() }),
  /** Add or replace one DIARY entry of a task (by its id). */
  z.strictObject({ ...base, op: z.literal("saveTaskNote"), taskId: IdSchema, note: TaskNoteSchema }),
  /** Remove one DIARY entry of a task. */
  z.strictObject({ ...base, op: z.literal("deleteTaskNote"), taskId: IdSchema, noteId: IdSchema }),
  /** Drag-and-drop in PRIORITY: only this card's rank changes. */
  z.strictObject({ ...base, op: z.literal("moveTask"), taskId: IdSchema, rank: RankSchema }),
  /** A rank typed on a PRIORITY card (null = back to its position). */
  z.strictObject({ ...base, op: z.literal("setTaskRank"), taskId: IdSchema, userRank: PlacementSchema.shape.userRank.unwrap().nullable() }),
  /** The card left (true) or rejoined (false) its ranked folder's group. */
  z.strictObject({ ...base, op: z.literal("setTaskOwnRank"), taskId: IdSchema, ownRank: z.boolean() }),
  /** A task's mode: sync or async. The latest one wins. */
  z.strictObject({ ...base, op: z.literal("setTaskMode"), taskId: IdSchema, mode: TaskModeSchema }),
  /** The PRIORITY row a card shares with other async cards (null = a row of its own). */
  z.strictObject({ ...base, op: z.literal("setTaskRow"), taskId: IdSchema, rowId: IdSchema.nullable() }),
  /** The reason a log deviated (null = none). The latest one wins. */
  z.strictObject({ ...base, op: z.literal("setLogReason"), logId: IdSchema, reason: ReasonSchema.nullable() }),
  /** Create or replace a SCHEDULED priority list (the whole row). */
  z.strictObject({ ...base, op: z.literal("saveSlot"), slot: PrioritySlotSchema }),
  z.strictObject({ ...base, op: z.literal("deleteSlot"), slotId: IdSchema }),
  /** Hide a past activity from the suggestion chips (logs untouched). */
  z.strictObject({ ...base, op: z.literal("hideActivity"), hidden: HiddenActivitySchema }),
  /** Show it again. */
  z.strictObject({ ...base, op: z.literal("unhideActivity"), hiddenId: IdSchema }),
  /** Erase every rank typed on cards and folder blocks (a drag, queueing or adding did it). */
  z.strictObject({ ...base, op: z.literal("clearTaskRanks") }),
  /** Older versions: a folder's rank from the TASKS tab. Kept so old outboxes still sync; ignored. */
  z.strictObject({ ...base, op: z.literal("setFolderPriority"), folderId: IdSchema, priority: FolderSchema.shape.priority.unwrap().nullable() }),
  z.strictObject({ ...base, op: z.literal("createLog"), entry: LogEntrySchema }),
  z.strictObject({ ...base, op: z.literal("deleteLog"), logId: IdSchema }),
  /** Hard delete every log with day < `before`; also arms the purge guard. */
  z.strictObject({ ...base, op: z.literal("purgeLogsBefore"), before: DaySchema }),
  /** Drop a task into the WAITING QUEUE (it leaves the visible priority list). */
  z.strictObject({ ...base, op: z.literal("queueTask"), taskId: IdSchema, queuedAt: z.int().min(0) }),
  /** Pull a task out of the WAITING QUEUE: back into the visible list at `rank`. */
  z.strictObject({ ...base, op: z.literal("dequeueTask"), taskId: IdSchema, rank: RankSchema }),
  /** Append one PRIORITY HISTORY snapshot. */
  z.strictObject({ ...base, op: z.literal("recordPriority"), snapshot: PrioritySnapshotSchema }),
  /** The one shared TIMER restarted at `startMs`. The latest start wins. */
  z.strictObject({ ...base, op: z.literal("setTimerStart"), startMs: z.int().min(0) }),
  // ── TASKS tab folders: browsing only, no effect anywhere else ──
  z.strictObject({ ...base, op: z.literal("createFolder"), folder: FolderSchema }),
  z.strictObject({ ...base, op: z.literal("renameFolder"), folderId: IdSchema, name: FolderSchema.shape.name }),
  /**
   * Into `parentId` (null = top level) at `rank`, in the recent area if `top`.
   * Refused if it would put a folder inside itself.
   */
  z.strictObject({
    ...base,
    op: z.literal("moveFolder"),
    folderId: IdSchema,
    parentId: IdSchema.nullable(),
    rank: RankSchema,
    top: z.boolean().optional(),
  }),
  /** Hard delete of ONE folder (older versions). The device sends the deletes of its tasks and sub-folders too. */
  z.strictObject({ ...base, op: z.literal("deleteFolder"), folderId: IdSchema }),
  /** SOFT delete of ONE folder (it also leaves the PRIORITY list) or restore (null). The device sends its tasks' and sub-folders' too. */
  z.strictObject({ ...base, op: z.literal("setFolderDeleted"), folderId: IdSchema, deletedAt: z.int().min(0).nullable() }),
  /** Put a task in a folder (null = top level) at `folderRank` in the TASKS tab, in the recent area if `folderTop`. */
  z.strictObject({
    ...base,
    op: z.literal("setTaskFolder"),
    taskId: IdSchema,
    folderId: IdSchema.nullable(),
    folderRank: RankSchema,
    folderTop: z.boolean().optional(),
  }),
]);
export type Change = z.infer<typeof ChangeSchema>;
export type ChangeOp = Change["op"];
/** A change before it gets its changeId (distributes over the union). */
export type NewChange = Change extends infer C ? (C extends Change ? Omit<C, "changeId"> : never) : never;

export const PushRequestSchema = z.strictObject({
  changes: z.array(ChangeSchema).min(1).max(SYNC_LIMITS.maxPushChanges),
});
export type PushRequest = z.infer<typeof PushRequestSchema>;

/**
 * applied: change took effect.
 * ignored: change was valid but had no effect, and the device should drop it:
 *   - "deleted":   target task was deleted elsewhere (delete wins over edit/move)
 *   - "purged":    log day is before the purge date (purge guard)
 *   - "notFound":  nothing to delete/update (already gone)
 *   - "invalid":   would break a rule only the server can see (a folder moved
 *                  inside itself); the server re-sends the row as it is
 */
export const IgnoredReasonSchema = z.enum(["deleted", "purged", "notFound", "invalid"]);
export type IgnoredReason = z.infer<typeof IgnoredReasonSchema>;

export const ChangeResultSchema = z.discriminatedUnion("status", [
  z.strictObject({ changeId: IdSchema, status: z.literal("applied") }),
  z.strictObject({ changeId: IdSchema, status: z.literal("ignored"), reason: IgnoredReasonSchema }),
]);
export type ChangeResult = z.infer<typeof ChangeResultSchema>;

export const PushResponseSchema = z.strictObject({
  results: z.array(ChangeResultSchema),
});
export type PushResponse = z.infer<typeof PushResponseSchema>;

// ───────────── pull (server → device) ─────────────

const Cursor = z.int().min(0);

/**
 * incremental: apply `upserts` and `deletes` on top of local data.
 * snapshot:    the device's cursor is older than the retained change_log
 *              (offline > 30 days) or 0 (first sync): REPLACE all local
 *              synced data with `upserts` (deletes are empty).
 * hasMore:     pull again with the new cursor to get the next page.
 * timerStart:  start of the one shared TIMER (null: no device has set it yet).
 */
export const PullResponseSchema = z.strictObject({
  mode: z.enum(["incremental", "snapshot"]),
  cursor: Cursor,
  hasMore: z.boolean(),
  purgedBefore: DaySchema.nullable(),
  timerStart: z.int().min(0).nullable(),
  upserts: z.strictObject({
    tasks: z.array(TaskSchema),
    placements: z.array(PlacementSchema),
    logEntries: z.array(LogEntrySchema),
    priorityHistory: z.array(PrioritySnapshotSchema),
    folders: z.array(FolderSchema),
    prioritySlots: z.array(PrioritySlotSchema),
    hiddenActivities: z.array(HiddenActivitySchema),
  }),
  deletes: z.strictObject({
    tasks: z.array(IdSchema),
    placements: z.array(IdSchema), // by taskId
    logEntries: z.array(IdSchema),
    folders: z.array(IdSchema),
    prioritySlots: z.array(IdSchema),
    hiddenActivities: z.array(IdSchema),
  }),
});
export type PullResponse = z.infer<typeof PullResponseSchema>;

// ───────────── real-time poke (server → device, SSE) ─────────────

export const SyncEventSchema = z.strictObject({
  type: z.literal("changed"),
  cursor: Cursor,
});
export type SyncEvent = z.infer<typeof SyncEventSchema>;
