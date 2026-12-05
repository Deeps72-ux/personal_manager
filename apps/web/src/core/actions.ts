/**
 * Client use cases. Each user action:
 *   1. builds ONE Change (the same message the server understands),
 *   2. in one local transaction: appends it to the outbox AND applies it to
 *      the local copy (so the UI updates instantly, even offline),
 *   3. asks for a sync.
 */
import {
  DaySchema,
  LIMITS,
  activityKey,
  TaskSchema,
  REASON_MAX,
  ReasonSchema,
  dayBounds,
  formatSeconds,
  isValidDay,
  logSpan,
  parseActivity,
  parseSecondsInput,
  effectiveHistory,
  inForceAt,
  latestConfirmed,
  rankAt,
  splitByDay,
  uuidv7,
  uuidv7Time,
  FlowSchema,
  FlowFollowSchema,
  type Change,
  type Day,
  type Flow,
  type FlowFollow,
  type LogEntry,
  type NewChange,
  type PlanEntry,
  type PlanList,
  type PrioritySlot,
  type Task,
  type TaskMode,
  type TaskNote,
  type PhotoCard,
  NOTES_MAX,
  TaskNoteSchema,
} from "@pm/shared";
import { applyChangeLocally } from "./apply-change.ts";
import { buildFolderTree, nameKey, type FolderId, type FolderTree } from "./folders.ts";
import { ValidationError } from "./errors.ts";
import type { LocalStore, LocalTx, SyncTrigger } from "./ports.ts";
import { piecesToLog, singleSegment, type LoggedPiece, type Segment } from "./split.ts";
import { dayLayout, fitsInFree } from "./timeline.ts";
import {
  canConfirm,
  closeUpRanks,
  coveringFolder,
  isQueued,
  listItems,
  planEntries,
  isAsyncTask,
  modeOf,
  rankedList,
  rowsOf,
  sortedRanks,
  visibleOrder,
  type RankedCard,
} from "./views.ts";
import { snapshotList } from "./periods.ts";
import { atStart, EMPTY_FLOW, validFollow } from "./flow.ts";
import { REASON_FOLDER_NAME } from "../config.ts";

async function record(tx: LocalTx, c: NewChange): Promise<Change> {
  const change = { changeId: uuidv7(), ...c } as Change;
  await tx.enqueue(change);
  await applyChangeLocally(tx, change);
  return change;
}

/** Two logs at most this far apart (end → start) touch. Timer logs end on a whole second. */
const ADJACENT_MS = 1000;

/**
 * Write `entry`, merged with every log of the same activity on its day that
 * touches it (end to start, at most a second apart): those are deleted and one
 * log covering them all is created. Returns what was written.
 */
async function createLogMerged(tx: LocalTx, entry: LogEntry): Promise<LogEntry> {
  if (entry.startMs == null) {
    await record(tx, { op: "createLog", entry });
    return entry;
  }
  const key = activityKey(entry.taskTitle);
  const mode = entry.mode ?? "sync";
  const same = (await tx.listLogsForDay(entry.day)).filter(
    (l) => l.id !== entry.id && l.startMs != null && activityKey(l.taskTitle) === key && (l.mode ?? "sync") === mode,
  );
  let start = entry.startMs;
  let end = entry.startMs + entry.seconds * 1000;
  const absorbed: LogEntry[] = [];
  for (let grew = true; grew; ) {
    grew = false;
    for (const l of same) {
      if (absorbed.includes(l)) continue;
      const ls = l.startMs!;
      const le = ls + l.seconds * 1000;
      if (le < start - ADJACENT_MS || ls > end + ADJACENT_MS) continue;
      if (le > start + ADJACENT_MS && ls < end - ADJACENT_MS) continue; // overlapping: not ours to touch
      absorbed.push(l);
      start = Math.min(start, ls);
      end = Math.max(end, le);
      grew = true;
    }
  }
  if (absorbed.length === 0) {
    await record(tx, { op: "createLog", entry });
    return entry;
  }
  for (const l of absorbed) await record(tx, { op: "deleteLog", logId: l.id });
  await dropReminders(tx, absorbed.map((l) => l.id));
  const first = [entry, ...absorbed].sort((a, b) => a.startMs! - b.startMs!)[0]!;
  const reason = entry.reason ?? absorbed.find((l) => l.reason)?.reason;
  const taskIds = [...new Set([entry, ...absorbed].flatMap((l) => l.taskIds ?? []))];
  const merged: LogEntry = {
    ...entry,
    taskTitle: first.taskTitle,
    startMs: start,
    seconds: Math.floor((end - start) / 1000),
    ...(reason ? { reason } : {}),
    ...(taskIds.length > 0 ? { taskIds } : {}),
  };
  await record(tx, { op: "createLog", entry: merged });
  return merged;
}

interface Deps {
  store: LocalStore;
  sync: SyncTrigger;
}

/** Delete the REMINDER cards asking for the reason of these logs. */
async function dropReminders(tx: LocalTx, logIds: readonly string[]): Promise<void> {
  if (logIds.length === 0) return;
  const ids = new Set(logIds);
  for (const t of await tx.listTasks()) if (t.reasonLogId && ids.has(t.reasonLogId)) await record(tx, { op: "deleteTask", taskId: t.id });
}

/**
 * PRIORITY HISTORY: a CONFIRMED snapshot of the visible list (never the
 * queue), taken at `now`, when it differs from the latest confirmed one.
 * Only the confirm icon calls this: reordering, adding, deleting, queuing
 * and un-queuing never score until confirmed. Returns true if recorded.
 */
async function recordConfirmed(tx: LocalTx, now: number): Promise<boolean> {
  const order = visibleOrder(await tx.listTasks(), await tx.listPlacements(), await tx.listFolders());
  const history = await tx.listHistory();
  // Against the order in force NOW (a scheduled slot's list, during it).
  if (!canConfirm(order, inForceAt(effectiveHistory(history, await tx.listSlots()), now))) return false;
  // Strictly after the latest snapshot, so two in the same millisecond keep their order.
  const last = history.at(-1);
  const at = last ? Math.max(now, last.at + 1) : now;
  await record(tx, { op: "recordPriority", snapshot: { id: uuidv7(at), at, ...order, confirmed: true } });
  return true;
}

// ───────────── TASKS ─────────────

export interface NewTaskInput {
  title: string;
  description?: string | null;
  dueDate?: string | null;
  /** TASKS-tab folder to create it in (null or gone = top level). */
  folderId?: string | null;
}

export class TaskActions {
  private readonly deps: Deps;
  constructor(deps: Deps) {
    this.deps = deps;
  }

  /**
   * New tasks go to the very TOP of their folder in the TASKS tab (its
   * recent area, above the folders). They are NOT on the priority list
   * until added with "Add to list now".
   */
  async create(input: NewTaskInput): Promise<Task> {
    // ";" ends an activity in a log, so a title cannot contain one.
    if (input.title.includes(";")) throw new ValidationError("A title cannot contain ';'");
    const description = input.description?.trim() ? input.description.trim() : null;
    const dueDate = input.dueDate?.trim() ? input.dueDate.trim() : null;
    const parsed = TaskSchema.safeParse({ id: uuidv7(), title: input.title, description, dueDate });
    if (!parsed.success) throw new ValidationError(taskError(input.title, description, dueDate));

    const task = await this.deps.store.write(async (tx) => {
      const tree = await treeIn(tx);
      const folderId = input.folderId && tree.has(input.folderId) ? input.folderId : null;
      const task: Task = { ...parsed.data, folderId, folderRank: rankFor(tree, folderId, "task", null, TOP), folderTop: true };
      await record(tx, { op: "createTask", task });
      return task;
    });
    this.deps.sync.requestSync();
    return task;
  }

  /**
   * SOFT delete: the task disappears from TASKS, PRIORITY and the queue, but
   * logs that link to it can still open it (and restore it). A REMINDER card
   * is hard-deleted instead: no trace. Past logs are untouched either way.
   */
  async remove(taskId: string, now = Date.now()): Promise<void> {
    await this.deps.store.write(async (tx) => {
      const task = await tx.getTask(taskId);
      if (!task) return;
      await removeTaskIn(tx, task, now);
    });
    this.deps.sync.requestSync();
  }

  /**
   * Bring a soft-deleted task back, at the top of its folder in TASKS (its
   * deleted parent folders come back too, empty of anything else). It is
   * not put back on the PRIORITY list.
   */
  async restore(taskId: string): Promise<void> {
    const done = await this.deps.store.write(async (tx) => {
      const task = await tx.getTask(taskId);
      if (!task || task.deletedAt == null) return false;
      await restoreTaskIn(tx, task);
      return true;
    });
    if (done) this.deps.sync.requestSync();
  }

  /** The task's DESCRIPTION (written in its Notes view). Empty = none. */
  async setDescription(taskId: string, text: string): Promise<void> {
    const description = text.trim() ? text : null;
    if (description && description.length > LIMITS.descriptionMax) {
      throw new ValidationError(`Description must be at most ${LIMITS.descriptionMax} characters`);
    }
    const changed = await this.deps.store.write(async (tx) => {
      const task = await tx.getTask(taskId);
      if (!task || (task.description ?? null) === description) return false;
      await record(tx, { op: "updateTask", taskId, patch: { description } });
      return true;
    });
    if (changed) this.deps.sync.requestSync();
  }

  /** A new DIARY entry on the task, dated `now`. */
  async addNote(taskId: string, text: string, now = Date.now()): Promise<TaskNote> {
    const note = checkNote({ id: uuidv7(now), atMs: now, text });
    await this.deps.store.write(async (tx) => {
      const task = await tx.getTask(taskId);
      if (!task) throw new ValidationError("That task is gone");
      if ((task.notes?.length ?? 0) >= NOTES_MAX) throw new ValidationError(`A task can hold at most ${NOTES_MAX} entries`);
      await record(tx, { op: "saveTaskNote", taskId, note });
    });
    this.deps.sync.requestSync();
    return note;
  }

  /** Change the text of a DIARY entry (its date stays; it is marked edited). */
  async editNote(taskId: string, noteId: string, text: string, now = Date.now()): Promise<void> {
    const changed = await this.deps.store.write(async (tx) => {
      const old = (await tx.getTask(taskId))?.notes?.find((n) => n.id === noteId);
      if (!old) throw new ValidationError("That entry was deleted");
      const note = checkNote({ ...old, text, editedMs: now });
      if (note.text === old.text) return false;
      await record(tx, { op: "saveTaskNote", taskId, note });
      return true;
    });
    if (changed) this.deps.sync.requestSync();
  }

  async deleteNote(taskId: string, noteId: string): Promise<void> {
    await this.deps.store.write((tx) => record(tx, { op: "deleteTaskNote", taskId, noteId }));
    this.deps.sync.requestSync();
  }
}

/** A valid diary entry, or throws with a message for the user. */
function checkNote(note: TaskNote): TaskNote {
  const parsed = TaskNoteSchema.safeParse(note);
  if (parsed.success) return parsed.data;
  throw new ValidationError(note.text.trim() ? `An entry can be at most ${LIMITS.descriptionMax} characters` : "Type something first");
}

/** Soft-delete `task` (a REMINDER card is hard-deleted: no trace). */
async function removeTaskIn(tx: LocalTx, task: Task, now: number): Promise<void> {
  if (task.reasonLogId) await record(tx, { op: "deleteTask", taskId: task.id });
  else if (task.deletedAt == null) await record(tx, { op: "setTaskDeleted", taskId: task.id, deletedAt: now });
}

/** Un-delete `task` and its deleted parent folders; it goes to the top of its folder in TASKS. */
async function restoreTaskIn(tx: LocalTx, task: Task): Promise<void> {
  const all = new Map((await tx.listAllFolders()).map((f) => [f.id, f]));
  const seen = new Set<string>();
  for (let id = task.folderId ?? null; id && !seen.has(id); id = all.get(id)?.parentId ?? null) {
    seen.add(id);
    const f = all.get(id);
    if (f?.deletedAt != null) await record(tx, { op: "setFolderDeleted", folderId: f.id, deletedAt: null });
  }
  await record(tx, { op: "setTaskDeleted", taskId: task.id, deletedAt: null });
  const tree = await treeIn(tx);
  const folderId = task.folderId && tree.has(task.folderId) ? task.folderId : null;
  await record(tx, { op: "setTaskFolder", taskId: task.id, folderId, folderRank: rankFor(tree, folderId, "task", task.id, TOP), folderTop: true });
}

// ───────────── FLOWCHARTS ─────────────

/**
 * A task's FLOWCHART and where the user is when following it. Saving a
 * flowchart with no steps removes it; saving one that no longer has the
 * step Follow was on sends Follow back to the start.
 */
export class FlowActions {
  private readonly deps: Deps;
  constructor(deps: Deps) {
    this.deps = deps;
  }

  async save(taskId: string, flow: Flow | null): Promise<void> {
    const next = flow && flow.nodes.length > 0 ? flow : null;
    if (next) {
      const parsed = FlowSchema.safeParse(next);
      if (!parsed.success) throw new ValidationError(`Can't save this flowchart: ${parsed.error.issues[0]?.message ?? "invalid"}`);
    }
    await this.deps.store.write(async (tx) => {
      const task = await tx.getTask(taskId);
      if (!task) throw new ValidationError("That task was deleted");
      if (JSON.stringify(task.flow ?? null) === JSON.stringify(next)) return;
      await record(tx, { op: "setTaskFlow", taskId, flow: next });
      if (task.follow && JSON.stringify(validFollow(next ?? EMPTY_FLOW, task.follow)) !== JSON.stringify(task.follow)) {
        await record(tx, { op: "setTaskFollow", taskId, follow: null });
      }
    });
    this.deps.sync.requestSync();
  }

  /** Where Follow is now (the start = nothing kept). */
  async follow(taskId: string, follow: FlowFollow | null): Promise<void> {
    const next = follow && !atStart(follow) ? FlowFollowSchema.parse(follow) : null;
    await this.deps.store.write(async (tx) => {
      const task = await tx.getTask(taskId);
      if (!task || JSON.stringify(task.follow ?? null) === JSON.stringify(next)) return;
      await record(tx, { op: "setTaskFollow", taskId, follow: next });
    });
    this.deps.sync.requestSync();
  }
}

// ───────────── TASKS tab folders ─────────────

async function treeIn(tx: LocalTx): Promise<FolderTree> {
  return buildFolderTree(await tx.listFolders(), await tx.listTasks(), await tx.listPlacements());
}

/**
 * Where an item goes in a folder's list: in the recent area (`top`, mixed
 * tasks and folders) or in its own block (folders or tasks), at `index` of
 * that part with the item itself left out (default: the end of that part).
 */
export interface Slot {
  top: boolean;
  index?: number;
}
/** The very top of a folder: where new and moved-in items go. */
export const TOP: Slot = { top: true, index: 0 };

/** Order key that puts an item of `kind` at `slot` of `parent` (`selfId` left out first). */
function rankFor(tree: FolderTree, parent: FolderId, kind: "task" | "folder", selfId: string | null, slot: Slot): string {
  const keys = tree
    .items(parent)
    .filter((e) => e.id !== selfId && (slot.top ? e.top : !e.top && e.kind === kind))
    .map((e) => e.key);
  return rankAt(keys, clampIndex(slot.index, keys.length));
}

const clampIndex = (index: number | undefined, length: number) =>
  index === undefined ? length : Math.max(0, Math.min(Math.trunc(index), length));

/** A trimmed, valid folder name not used by another folder in `parentId`, or throws. */
function checkName(tree: FolderTree, parentId: FolderId, name: string, self: string | null): string {
  const trimmed = name.trim();
  if (!trimmed) throw new ValidationError("Folder name is required");
  if (trimmed.length > LIMITS.titleMax) throw new ValidationError(`Folder name must be at most ${LIMITS.titleMax} characters`);
  if (tree.folders(parentId).some((f) => f.id !== self && nameKey(f.name) === nameKey(trimmed))) {
    throw new ValidationError(`There is already a folder called "${trimmed}" here`);
  }
  return trimmed;
}

/**
 * FOLDERS in the TASKS tab: create, rename, move, remove, and moving tasks
 * between them. Folders only shape the TASKS tab: moving things never
 * changes priority, the queue or logs.
 */
export class FolderActions {
  private readonly deps: Deps;
  constructor(deps: Deps) {
    this.deps = deps;
  }

  /** New folder at the very TOP of `parentId` (its recent area). Names are unique among siblings (ignoring case). */
  async create(name: string, parentId: FolderId = null): Promise<string> {
    const id = await this.deps.store.write(async (tx) => {
      const tree = await treeIn(tx);
      const parent = parentId && tree.has(parentId) ? parentId : null;
      const folder = { id: uuidv7(), name: checkName(tree, parent, name, null), parentId: parent, rank: rankFor(tree, parent, "folder", null, TOP), top: true };
      await record(tx, { op: "createFolder", folder });
      return folder.id;
    });
    this.deps.sync.requestSync();
    return id;
  }

  async rename(folderId: string, name: string): Promise<void> {
    const changed = await this.deps.store.write(async (tx) => {
      const tree = await treeIn(tx);
      const folder = tree.get(folderId);
      if (!folder) return false;
      const trimmed = checkName(tree, tree.parentOf(folderId), name, folderId);
      if (trimmed === folder.name) return false;
      await record(tx, { op: "renameFolder", folderId, name: trimmed });
      return true;
    });
    if (changed) this.deps.sync.requestSync();
  }

  /**
   * SOFT delete of the folder, its sub-folders and EVERY task inside them
   * (each task removed exactly like TASKS ✕: it leaves priority and the
   * queue, logs can still open it; reminder cards are hard-deleted).
   */
  async remove(folderId: string, now = Date.now()): Promise<void> {
    const removed = await this.deps.store.write(async (tx) => {
      const tree = await treeIn(tx);
      if (!tree.has(folderId)) return false;
      const folders = [tree.get(folderId)!, ...tree.descendants(folderId)];
      for (const f of folders) for (const t of tree.tasks(f.id)) await removeTaskIn(tx, t, now);
      for (const f of folders.reverse()) await record(tx, { op: "setFolderDeleted", folderId: f.id, deletedAt: now });
      return true;
    });
    if (removed) this.deps.sync.requestSync();
  }

  /**
   * Move a folder into `parentId` (null = top level) at `slot` (default: the
   * very top). Refused into itself or one of its own sub-folders, or next to
   * a folder with the same name.
   */
  async moveFolder(folderId: string, parentId: FolderId, slot: Slot = TOP): Promise<void> {
    const moved = await this.deps.store.write(async (tx) => {
      const tree = await treeIn(tx);
      const folder = tree.get(folderId);
      if (!folder) return false;
      const parent = parentId && tree.has(parentId) ? parentId : null;
      if (tree.contains(folderId, parent)) throw new ValidationError("A folder cannot go inside itself");
      if (parent !== tree.parentOf(folderId)) checkName(tree, parent, folder.name, folderId);
      const rank = rankFor(tree, parent, "folder", folderId, slot);
      if (parent === folder.parentId && rank === folder.rank && slot.top === !!folder.top) return false;
      await record(tx, { op: "moveFolder", folderId, parentId: parent, rank, top: slot.top });
      return true;
    });
    if (moved) this.deps.sync.requestSync();
  }

  /** Move a task into `folderId` (null = top level) at `slot` (default: the very top). */
  async moveTask(taskId: string, folderId: FolderId, slot: Slot = TOP): Promise<void> {
    const moved = await this.deps.store.write(async (tx) => {
      const tree = await treeIn(tx);
      const task = await tx.getTask(taskId);
      if (!task) return false;
      const target = folderId && tree.has(folderId) ? folderId : null;
      const folderRank = rankFor(tree, target, "task", taskId, slot);
      await record(tx, { op: "setTaskFolder", taskId, folderId: target, folderRank, folderTop: slot.top });
      return true;
    });
    if (moved) this.deps.sync.requestSync();
  }

  /**
   * COPY a task into `folderId` (null = top level; its own folder is fine):
   * a NEW, independent card at the very top there. It keeps the title,
   * description, due date, mode, flowchart and diary notes. Following the
   * flowchart starts again from the beginning. It does not join the priority list, it is never a
   * reminder card, and past logs stay with the original. Same title: a
   * later log of it links to both cards. Null if the task is gone.
   */
  async copyTask(taskId: string, folderId: FolderId): Promise<Task | null> {
    const copy = await this.deps.store.write(async (tx) => {
      const task = await tx.getTask(taskId);
      if (!task || task.deletedAt != null) return null;
      const tree = await treeIn(tx);
      const target = folderId && tree.has(folderId) ? folderId : null;
      const copy: Task = {
        id: uuidv7(),
        title: task.title,
        description: task.description,
        dueDate: task.dueDate,
        folderId: target,
        folderRank: rankFor(tree, target, "task", null, TOP),
        folderTop: true,
        ...(task.flow ? { flow: task.flow } : {}),
        ...(task.mode ? { mode: task.mode } : {}),
        ...(task.notes && task.notes.length > 0 ? { notes: task.notes } : {}),
      };
      await record(tx, { op: "createTask", task: copy });
      return copy;
    });
    if (copy) this.deps.sync.requestSync();
    return copy;
  }
}

function taskError(title: string, description: string | null, dueDate: string | null): string {
  if (!title.trim()) return "Title is required";
  if (title.trim().length > LIMITS.titleMax) return `Title must be at most ${LIMITS.titleMax} characters`;
  if (description && description.length > LIMITS.descriptionMax)
    return `Description must be at most ${LIMITS.descriptionMax} characters`;
  if (dueDate && !isValidDay(dueDate)) return "Due date must be a real date";
  return "Invalid task";
}

// ───────────── PRIORITY ─────────────

/** An item of the PRIORITY list: a task card or a FOLDER block. */
export interface ItemRef {
  kind: "task" | "folder";
  id: string;
}
const refKey = (r: ItemRef) => `${r.kind}:${r.id}`;
const refOf = (key: string): ItemRef => {
  const at = key.indexOf(":");
  return { kind: key.slice(0, at) as ItemRef["kind"], id: key.slice(at + 1) };
};

/** The visible PRIORITY list as shown, with each item's rank. */
async function rankedIn(tx: LocalTx): Promise<RankedCard[]> {
  const placements = (await tx.listPlacements()).filter((p) => !isQueued(p));
  return rankedList(await tx.listTasks(), placements, await tx.listFolders());
}

/** Order key for the very top of the visible list. */
async function topKey(tx: LocalTx): Promise<string> {
  const items = listItems(await tx.listTasks(), (await tx.listPlacements()).filter((p) => !isQueued(p)), await tx.listFolders());
  return rankAt(
    items.map((i) => i.key),
    0,
  );
}

/** Order key after every key in use (task cards, queued ones, folder blocks). */
async function endKey(tx: LocalTx): Promise<string> {
  const keys = sortedRanks(await tx.listPlacements(), await tx.listFolders());
  return rankAt(keys, keys.length);
}

async function setKey(tx: LocalTx, ref: ItemRef, key: string): Promise<void> {
  if (ref.kind === "task") await record(tx, { op: "moveTask", taskId: ref.id, rank: key });
  else await record(tx, { op: "setFolderListRank", folderId: ref.id, rank: key });
}

async function takeOff(tx: LocalTx, ref: ItemRef): Promise<void> {
  if (ref.kind === "task") await record(tx, { op: "removeFromList", taskId: ref.id });
  else await record(tx, { op: "setFolderListRank", folderId: ref.id, rank: null });
}

/**
 * A drag, adding, removing or the queue: every rank typed on an item is
 * erased and the list order becomes `refs` (the visible list, top first),
 * so positions are what the user sees.
 */
async function eraseCardRanks(tx: LocalTx, refs: readonly ItemRef[]): Promise<void> {
  const placements = await tx.listPlacements();
  const folders = await tx.listFolders();
  const typed = placements.some((p) => p.userRank !== null && p.userRank !== undefined) || folders.some((f) => f.listUserRank !== null && f.listUserRank !== undefined);
  if (typed) await record(tx, { op: "clearTaskRanks" });
  const items = listItems(await tx.listTasks(), placements.filter((p) => !isQueued(p)), folders);
  const current = items.map(refKey);
  const keyOf = new Map(items.map((i) => [refKey(i), i.key]));
  const wanted = refs.map(refKey).filter((k) => keyOf.has(k));
  const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id, i) => id === b[i]);
  if (same(current, wanted)) return;
  // One item moved: only its key changes (two devices moving different items never conflict).
  for (const x of wanted) {
    const others = wanted.filter((id) => id !== x);
    if (!same(current.filter((id) => id !== x), others)) continue;
    const all = others.map((k) => keyOf.get(k)!).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const next = others[wanted.indexOf(x)];
    const at = next === undefined ? all.length : all.indexOf(keyOf.get(next)!);
    await setKey(tx, refOf(x), rankAt(all, at));
    return;
  }
  // Otherwise fresh keys in the wanted order.
  const keys: string[] = [];
  for (const k of wanted) {
    const key = rankAt(keys, keys.length);
    keys.push(key);
    if (keyOf.get(k) !== key) await setKey(tx, refOf(k), key);
  }
}

/** The visible list as ROWS (top first): each row one sync card / folder block, or several async cards. */
type Rows = ItemRef[][];

async function currentRows(tx: LocalTx): Promise<Rows> {
  return rowsOf(await rankedIn(tx)).map((row) => row.map((c) => ({ kind: c.kind, id: c.id })));
}

/** `rows` without `refs` (rows left empty are dropped). */
function without(rows: Rows, ...refs: readonly ItemRef[]): Rows {
  const gone = new Set(refs.map(refKey));
  return rows.map((row) => row.filter((r) => !gone.has(refKey(r)))).filter((row) => row.length > 0);
}

/**
 * Make the visible list exactly `rows` (top first). Typed ranks are erased
 * and order keys follow the rows. A row of several ASYNC task cards gets one
 * row id; any other row is split into rows of one (sync tasks never share a
 * rank), and a card alone in its row keeps no row id.
 */
async function writeRows(tx: LocalTx, rows: Rows): Promise<void> {
  const seen = new Set<string>();
  const clean = rows
    .map((row) =>
      row.filter((r) => {
        if (seen.has(refKey(r))) return false;
        seen.add(refKey(r));
        return true;
      }),
    )
    .filter((row) => row.length > 0);
  await eraseCardRanks(tx, clean.flat());
  const tasks = new Map((await tx.listTasks()).map((t) => [t.id, t]));
  const placements = new Map((await tx.listPlacements()).map((p) => [p.taskId, p]));
  const rowOf = (r: ItemRef) => (r.kind === "task" ? (placements.get(r.id)?.rowId ?? null) : null);
  const used = new Set<string>();
  for (const row of clean) {
    const shared = row.length > 1 && row.every((r) => r.kind === "task" && isAsyncTask(tasks.get(r.id)));
    if (!shared) {
      for (const r of row) if (rowOf(r) !== null) await record(tx, { op: "setTaskRow", taskId: r.id, rowId: null });
      continue;
    }
    const rowId = row.map(rowOf).find((id): id is string => id !== null && !used.has(id)) ?? uuidv7();
    used.add(rowId);
    for (const r of row) if (rowOf(r) !== rowId) await record(tx, { op: "setTaskRow", taskId: r.id, rowId });
  }
}

/** The tasks inside a folder and all its sub-folders, in the TASKS tab's order. */
function tasksInside(tree: FolderTree, folderId: string): Task[] {
  const out: Task[] = [];
  const walk = (id: string) => {
    for (const e of tree.items(id)) {
      if (e.kind === "task") out.push(e.task);
      else walk(e.id);
    }
  };
  walk(folderId);
  return out;
}

/** Why "Add to list now" did nothing. */
export type AddToListResult = { ok: true } | { ok: false; error: string };

export class PriorityActions {
  private readonly deps: Deps;
  constructor(deps: Deps) {
    this.deps = deps;
  }

  /**
   * "Add to list now" (TASKS tab), on top of the list shown (press ✓ to score it).
   *   A task: one row of its own (#1); a task waiting in the queue comes out
   *     (and stays async). Nothing happens, with a reason, when it is on the
   *     list already or inside a folder block that is.
   *   A folder: its tasks (sub-folders included, TASKS tab order; tasks waiting
   *     in the queue keep waiting) go on top: first ONE row of all its async
   *     tasks, then each sync task in a row of its own. Tasks already on the
   *     list move up there. After that the rows are ordinary rows: tasks
   *     added to the folder later are not added. A folder block an older
   *     version put on the list is replaced the same way.
   */
  async addToList(ref: ItemRef): Promise<AddToListResult> {
    const result = await this.deps.store.write(async (tx): Promise<AddToListResult> => {
      const tasks = await tx.listTasks();
      const folders = await tx.listFolders();
      const tree = buildFolderTree(folders, tasks);
      const before = await currentRows(tx);
      if (ref.kind === "task") {
        const task = tasks.find((t) => t.id === ref.id);
        if (!task) return { ok: false, error: "That task was deleted" };
        const by = coveringFolder(tree, { kind: "task", task });
        if (by) return { ok: false, error: `Already on the list: inside "${by.name}"` };
        const p = await tx.getPlacement(task.id);
        if (p && !isQueued(p)) return { ok: false, error: "Already on the list" };
        await record(tx, { op: "addTaskToList", taskId: task.id, rank: await topKey(tx) });
        await writeRows(tx, [[ref], ...without(before, ref)]);
        return { ok: true };
      }
      const folder = tree.get(ref.id);
      if (!folder) return { ok: false, error: "That folder was deleted" };
      const by = coveringFolder(tree, { kind: "folder", id: folder.id });
      if (by) return { ok: false, error: `Already on the list: inside "${by.name}"` };
      const placements = new Map((await tx.listPlacements()).map((p) => [p.taskId, p]));
      const inside = tasksInside(tree, folder.id);
      const adding = inside.filter((t) => {
        const p = placements.get(t.id);
        return !(p && isQueued(p));
      });
      if (adding.length === 0) {
        return { ok: false, error: inside.length ? `Every task in "${folder.name}" is waiting in the queue` : `"${folder.name}" has no tasks` };
      }
      // Folder blocks from older versions (this one, or ones inside it) leave the list: their tasks come instead.
      const blocks = [folder, ...tree.descendants(folder.id)].filter((f) => f.listRank);
      for (const f of blocks) await record(tx, { op: "setFolderListRank", folderId: f.id, rank: null });
      for (const t of adding) if (!placements.has(t.id)) await record(tx, { op: "addTaskToList", taskId: t.id, rank: await topKey(tx) });
      const refs = adding.map((t): ItemRef => ({ kind: "task", id: t.id }));
      const asyncRow = adding.filter((t) => isAsyncTask(t)).map((t): ItemRef => ({ kind: "task", id: t.id }));
      const syncRows = adding.filter((t) => !isAsyncTask(t)).map((t): ItemRef[] => [{ kind: "task", id: t.id }]);
      const rest = without(before, ...refs, ...blocks.map((f): ItemRef => ({ kind: "folder", id: f.id })));
      await writeRows(tx, [...(asyncRow.length ? [asyncRow] : []), ...syncRows, ...rest]);
      return { ok: true };
    });
    if (result.ok) this.deps.sync.requestSync();
    return result;
  }

  /** ✕ on an item: it leaves the list (a task stays in the TASKS tab). Not scored until ✓. */
  async remove(ref: ItemRef): Promise<void> {
    const done = await this.deps.store.write(async (tx) => {
      const before = await currentRows(tx);
      if (!before.some((row) => row.some((r) => refKey(r) === refKey(ref)))) return false;
      await takeOff(tx, ref);
      if (ref.kind === "task" && (await tx.getPlacement(ref.id))?.rowId) await record(tx, { op: "setTaskRow", taskId: ref.id, rowId: null });
      await writeRows(tx, without(before, ref));
      return true;
    });
    if (done) this.deps.sync.requestSync();
  }

  /** Empty the list shown (the queue keeps waiting). Scores keep the confirmed list until ✓. */
  async empty(): Promise<void> {
    const done = await this.deps.store.write(async (tx) => {
      const before = await rankedIn(tx);
      if (before.length === 0) return false;
      for (const c of before) await takeOff(tx, c);
      await eraseCardRanks(tx, []);
      return true;
    });
    if (done) this.deps.sync.requestSync();
  }

  /**
   * Drop the item `id` (a task or folder id) as a ROW OF ITS OWN at row
   * `toRow` of the list as shown without it (0 = the top). It leaves the row
   * it shared, if any.
   */
  async move(id: string, toRow: number): Promise<void> {
    const moved = await this.deps.store.write(async (tx) => {
      const rows = await currentRows(tx);
      const ref = rows.flat().find((r) => r.id === id);
      if (!ref) return false;
      const from = rows.findIndex((row) => row.some((r) => r.id === id));
      const rest = without(rows, ref);
      const at = Math.max(0, Math.min(Math.trunc(toRow), rest.length));
      if (rows[from]!.length === 1 && at === from) return false;
      rest.splice(at, 0, [ref]);
      await writeRows(tx, rest);
      return true;
    });
    if (moved) this.deps.sync.requestSync();
  }

  /**
   * An ASYNC task card joins the row of `targetId` (any card of that row),
   * at its end: they share one rank. Refused for sync tasks, folder blocks,
   * and rows that are not all async tasks.
   */
  async joinRow(id: string, targetId: string): Promise<void> {
    const moved = await this.deps.store.write(async (tx) => {
      const rows = await currentRows(tx);
      const ref = rows.flat().find((r) => r.id === id);
      if (!ref || id === targetId) return false;
      const tasks = new Map((await tx.listTasks()).map((t) => [t.id, t]));
      const isAsyncRef = (r: ItemRef) => r.kind === "task" && isAsyncTask(tasks.get(r.id));
      if (!isAsyncRef(ref)) throw new ValidationError("Only async tasks can share a row: sync tasks each need their own rank");
      const rest = without(rows, ref);
      const target = rest.find((row) => row.some((r) => r.id === targetId));
      if (!target) return false;
      if (!target.every(isAsyncRef)) throw new ValidationError("That row has a sync task or a folder: only async tasks can share a row");
      if (rows.some((row) => row.includes(ref) && row.some((r) => r.id === targetId))) return false;
      target.push(ref);
      await writeRows(tx, rest);
      return true;
    });
    if (moved) this.deps.sync.requestSync();
  }

  /**
   * A task's mode: SYNC or ASYNC. A task waiting in the queue is always
   * async (it cannot be made sync until it leaves the queue). A task made
   * sync leaves the row it shared: it gets a row of its own right below it.
   */
  async setMode(taskId: string, mode: TaskMode): Promise<void> {
    const done = await this.deps.store.write(async (tx) => {
      const task = await tx.getTask(taskId);
      if (!task) throw new ValidationError("That task was deleted");
      const p = await tx.getPlacement(taskId);
      if (mode === "sync" && p && isQueued(p)) throw new ValidationError("A task in the waiting queue stays async until it leaves the queue");
      if (modeOf(task) === mode) return false;
      const before = await currentRows(tx);
      await record(tx, { op: "setTaskMode", taskId, mode });
      const at = before.findIndex((row) => row.some((r) => r.kind === "task" && r.id === taskId));
      if (mode === "sync" && at !== -1 && before[at]!.length > 1) {
        const ref: ItemRef = { kind: "task", id: taskId };
        const rows = before.map((row) => row.filter((r) => refKey(r) !== refKey(ref)));
        rows.splice(at + 1, 0, [ref]);
        await writeRows(tx, rows);
      }
      return true;
    });
    if (done) this.deps.sync.requestSync();
  }

  /**
   * Pull a task out of the WAITING QUEUE (the bottom one, first in): it goes
   * back into the visible list as the TOP row (#1), alone, and stays async.
   * Not scored until confirmed.
   */
  async dequeue(taskId: string): Promise<void> {
    const done = await this.deps.store.write(async (tx) => {
      const p = await tx.getPlacement(taskId);
      if (!p || !isQueued(p)) return false;
      const before = await currentRows(tx);
      await record(tx, { op: "dequeueTask", taskId, rank: await topKey(tx) });
      await writeRows(tx, [[{ kind: "task", id: taskId }], ...before]);
      return true;
    });
    if (done) this.deps.sync.requestSync();
  }

  /**
   * Drop a task card into the WAITING QUEUE: it leaves the visible list,
   * starts waiting from `now`, and becomes ASYNC (locked while it waits).
   * Folder blocks can't wait.
   */
  async enqueue(taskId: string, now = Date.now()): Promise<void> {
    const queued = await this.deps.store.write(async (tx) => {
      const p = await tx.getPlacement(taskId);
      if (!p || isQueued(p)) return false;
      const ref: ItemRef = { kind: "task", id: taskId };
      const before = await currentRows(tx);
      await record(tx, { op: "queueTask", taskId, queuedAt: now });
      if (!isAsyncTask(await tx.getTask(taskId))) await record(tx, { op: "setTaskMode", taskId, mode: "async" });
      if (p.rowId) await record(tx, { op: "setTaskRow", taskId, rowId: null });
      await writeRows(tx, without(before, ref));
      return true;
    });
    if (queued) this.deps.sync.requestSync();
  }

  /**
   * The confirm icon: snapshot the visible list as it is now, time-stamped
   * `now`. From then on, scores are taken against it. Does nothing (false)
   * when the list is empty or it is the order in force already.
   */
  async confirm(now = Date.now()): Promise<boolean> {
    const done = await this.deps.store.write((tx) => recordConfirmed(tx, now));
    if (done) this.deps.sync.requestSync();
    return done;
  }

  /**
   * RESTORE a past list as the visible one (not confirmed: press ✓ to score
   * it). Tasks and folders deleted since drop out; items shown now that are
   * not in it leave the list.
   */
  async restoreList(list: PlanList, now = Date.now()): Promise<void> {
    await this.deps.store.write((tx) => applyList(tx, list, now));
    this.deps.sync.requestSync();
  }

  /**
   * SCHEDULED slots that started or ended (call after a sync and every few
   * seconds). A slot that started: the visible list becomes its list and is
   * confirmed from its start (a snapshot with the slot's id, so two devices
   * doing it record one); the list it replaced is kept on the slot. A slot
   * that ended: that list comes back (unless the next slot starts right
   * away: then it is kept for the end of that one). A slot that ended
   * before any device saw it start changes nothing (scores still use it).
   */
  async applyDueSlots(now = Date.now()): Promise<boolean> {
    const done = await this.deps.store.write(async (tx) => {
      const slots = await tx.listSlots();
      if (slots.length === 0) return false;
      const confirmedIds = new Set((await tx.listHistory()).map((h) => h.id));
      let carried: PlanList | null = null;
      let changed = false;
      for (const [k, slot] of slots.entries()) {
        if (slot.startMs > now) break;
        const started = confirmedIds.has(slot.id);
        const running = now < slot.endMs;
        if (running && !started) {
          const restore = carried ?? (await captureList(tx, now));
          carried = null;
          await applyList(tx, slot.list, now);
          const order = visibleOrder(await tx.listTasks(), await tx.listPlacements(), await tx.listFolders());
          await record(tx, { op: "recordPriority", snapshot: { id: slot.id, at: slot.startMs, ...order, confirmed: true } });
          await record(tx, { op: "saveSlot", slot: { ...slot, restore, restored: false } });
          changed = true;
        } else if (!running && started && !slot.restored) {
          const next = slots[k + 1];
          if (next && next.startMs <= now && now < next.endMs && !confirmedIds.has(next.id)) carried = slot.restore ?? null;
          else if (slot.restore) await applyList(tx, slot.restore, now);
          await record(tx, { op: "saveSlot", slot: { ...slot, restored: true } });
          changed = true;
        }
      }
      return changed;
    });
    if (done) this.deps.sync.requestSync();
    return done;
  }

  /**
   * Upgrade from the versions that snapshotted every change: when there is
   * legacy history but nothing confirmed yet, confirm today's visible list
   * once, so a confirmed snapshot is always in force from here on. Legacy
   * snapshots never score (time before it is unscored). A new user (no history)
   * starts unscored until their first confirm. Call after a sync.
   */
  async ensureConfirmedStart(now = Date.now()): Promise<void> {
    const done = await this.deps.store.write(async (tx) => {
      const history = await tx.listHistory();
      if (history.length === 0 || latestConfirmed(history)) return false;
      return recordConfirmed(tx, now);
    });
    if (done) this.deps.sync.requestSync();
  }
}

/**
 * When a list is kept: `now`, or later than every task that exists (so only
 * tasks made after it count as new, even in the same millisecond).
 */
async function savedAtFor(tx: LocalTx, now: number): Promise<number> {
  return Math.max(now, ...(await tx.listTasks()).map((t) => uuidv7Time(t.id)));
}

/** The visible list as a list kept for later. */
async function captureList(tx: LocalTx, now: number): Promise<PlanList> {
  return { savedAt: await savedAtFor(tx, now), entries: planEntries(await rankedIn(tx)) };
}

/**
 * Make a kept list the visible one: tasks and folders deleted since are
 * dropped (the ranks below close up, ties kept), its tasks waiting in the
 * queue come out, and items shown now that are not in it leave the list.
 * Items that shared a rank share a row again (async tasks only: anything
 * else gets a row of its own).
 */
async function applyList(tx: LocalTx, list: PlanList, _now: number): Promise<void> {
  const tasks = new Set((await tx.listTasks()).map((t) => t.id));
  const folders = new Set((await tx.listFolders()).map((f) => f.id));
  const refs = list.entries.flatMap((e): (ItemRef & { rank: number })[] => {
    if (e.taskId) return tasks.has(e.taskId) ? [{ kind: "task", id: e.taskId, rank: e.rank }] : [];
    return e.folderId && folders.has(e.folderId) ? [{ kind: "folder", id: e.folderId, rank: e.rank }] : [];
  });
  const order = closeUpRanks(refs);
  const wanted = new Set(order.map(refKey));
  for (const c of await rankedIn(tx)) if (!wanted.has(refKey(c))) await takeOff(tx, c);
  for (const r of order) {
    if (r.kind === "task") {
      const p = await tx.getPlacement(r.id);
      if (!p || isQueued(p)) await record(tx, { op: "addTaskToList", taskId: r.id, rank: await endKey(tx) });
    } else {
      const f = await tx.getFolder(r.id);
      if (f && !f.listRank) await record(tx, { op: "setFolderListRank", folderId: r.id, rank: await endKey(tx) });
    }
  }
  await writeRows(tx, rowsOf(order).map((row) => row.map((r): ItemRef => ({ kind: r.kind, id: r.id }))));
}

const hhmmLocal = (t: number) => {
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
/** "Thu 3 Dec 09:00–11:34" in the device's time zone. */
export function slotLabel(s: { startMs: number; endMs: number }): string {
  const d = new Date(s.startMs);
  const day = d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
  return `${day} ${hhmmLocal(s.startMs)}–${hhmmLocal(s.endMs)}`;
}

/** Shortest scheduled slot. */
export const MIN_SLOT_MS = 60_000;

export interface SlotInput {
  /** Missing: a new slot. */
  id?: string;
  startMs: number;
  endMs: number;
  /** The list, best first. Missing when changing a slot's time only (it keeps its list). */
  entries?: readonly PlanEntry[];
}

/** The times of a slot, checked against the others; throws when refused. */
function checkSlotTimes(slots: readonly PrioritySlot[], id: string | undefined, startMs: number, endMs: number, now: number): { old: PrioritySlot | undefined; running: boolean; start: number } {
  const old = id ? slots.find((s) => s.id === id) : undefined;
  if (id && !old) throw new ValidationError("That scheduled list was deleted");
  const running = !!old && old.startMs <= now;
  if (old && old.endMs <= now) throw new ValidationError("A past slot cannot be changed");
  const start = running ? old.startMs : startMs;
  if (!Number.isFinite(start) || !Number.isFinite(endMs)) throw new ValidationError("Pick a start and an end");
  if (!running && start <= now) throw new ValidationError("The start must be in the future");
  if (endMs <= now) throw new ValidationError("The end must be in the future");
  if (endMs - start < MIN_SLOT_MS) throw new ValidationError("A slot must last at least a minute");
  const clash = slots.find((s) => s.id !== id && s.startMs < endMs && start < s.endMs);
  if (clash) throw new ValidationError(`Overlaps the scheduled list ${slotLabel(clash)}`);
  return { old, running, start };
}

/**
 * SCHEDULED priority lists: from a future start to its end, a list is in
 * force. Slots never overlap. A future slot can be changed or deleted; a
 * running one can only end earlier or later; past ones are kept as they were.
 */
export class SlotActions {
  private readonly deps: Deps & { priority: PriorityActions };
  constructor(deps: Deps & { priority: PriorityActions }) {
    this.deps = deps;
  }

  async save(input: SlotInput, now = Date.now()): Promise<PrioritySlot> {
    const startMs = Math.trunc(input.startMs);
    const endMs = Math.trunc(input.endMs);
    const slot = await this.deps.store.write(async (tx) => {
      const { old, running, start } = checkSlotTimes(await tx.listSlots(), input.id, startMs, endMs, now);
      let next: PrioritySlot;
      if (running) next = { ...old!, endMs };
      else if (old && !input.entries) next = { ...old, startMs: start, endMs };
      else {
        const entries = input.entries ?? [];
        if (entries.length === 0) throw new ValidationError("Put at least one task or folder in the list");
        next = {
          id: old?.id ?? uuidv7(now),
          startMs: start,
          endMs,
          list: { savedAt: await savedAtFor(tx, now), entries: entries.map((e) => ({ ...e })) },
        };
      }
      await record(tx, { op: "saveSlot", slot: next });
      return next;
    });
    this.deps.sync.requestSync();
    await this.deps.priority.applyDueSlots(now);
    return slot;
  }

  /**
   * The schedule icon in PRIORITY: the list shown becomes a SCHEDULED list
   * from `startMs` to `endMs` (no ✓), and the screen goes back to the list
   * in force now (if one is: a list was confirmed before).
   */
  async scheduleShown(startMs: number, endMs: number, now = Date.now()): Promise<PrioritySlot> {
    const slot = await this.deps.store.write(async (tx) => {
      const slots = await tx.listSlots();
      const { start } = checkSlotTimes(slots, undefined, Math.trunc(startMs), Math.trunc(endMs), now);
      const entries = planEntries(await rankedIn(tx));
      if (entries.length === 0) throw new ValidationError("The list is empty: add something from the Tasks tab first");
      const next: PrioritySlot = { id: uuidv7(now), startMs: start, endMs: Math.trunc(endMs), list: { savedAt: await savedAtFor(tx, now), entries } };
      await record(tx, { op: "saveSlot", slot: next });
      const running = inForceAt(effectiveHistory(await tx.listHistory(), slots), now);
      if (running) {
        const back = snapshotList(running, await tx.listTasks(), await tx.listFolders(), now);
        await applyList(tx, back, now);
      }
      return next;
    });
    this.deps.sync.requestSync();
    await this.deps.priority.applyDueSlots(now);
    return slot;
  }

  /** Delete a slot that has not started yet. */
  async remove(slotId: string, now = Date.now()): Promise<void> {
    const done = await this.deps.store.write(async (tx) => {
      const slot = await tx.getSlot(slotId);
      if (!slot) return false;
      if (slot.startMs <= now) throw new ValidationError("Only a slot that has not started can be deleted");
      await record(tx, { op: "deleteSlot", slotId });
      return true;
    });
    if (done) this.deps.sync.requestSync();
  }

  /** End the running slot now: the list from before it comes back. */
  async endNow(slotId: string, now = Date.now()): Promise<void> {
    const done = await this.deps.store.write(async (tx) => {
      const slot = await tx.getSlot(slotId);
      if (!slot || slot.startMs > now || slot.endMs <= now) return false;
      await record(tx, { op: "saveSlot", slot: { ...slot, endMs: Math.max(now, slot.startMs + 1) } });
      return true;
    });
    if (done) {
      this.deps.sync.requestSync();
      await this.deps.priority.applyDueSlots(now);
    }
  }
}

// ───────────── LOG ─────────────

/**
 * How an activity is logged: the title of its task, the task's mode and
 * description right now (frozen on the log), and the task(s) it links to.
 */
interface LoggedAs {
  title: string;
  mode: TaskMode;
  taskIds: string[];
  description: string | null;
}

/** What a log of `tasks` (the same title) records: mode and description of the first, links to all. */
const loggedAs = (title: string, tasks: readonly Task[]): LoggedAs => ({
  title,
  mode: modeOf(tasks[0]),
  taskIds: tasks.map((t) => t.id),
  description: tasks[0]?.description ?? null,
});

/** The folder called `name` (ignoring case) in `parentId`, made at its top if there is none. */
async function folderNamed(tx: LocalTx, name: string, parentId: FolderId): Promise<string> {
  const tree = await treeIn(tx);
  const found = tree.folders(parentId).find((f) => nameKey(f.name) === nameKey(name));
  if (found) return found.id;
  const folder = { id: uuidv7(), name: checkName(tree, parentId, name.slice(0, LIMITS.titleMax), null), parentId, rank: rankFor(tree, parentId, "folder", null, TOP), top: true };
  await record(tx, { op: "createFolder", folder });
  return folder.id;
}

/** A new task at the very top of `folderId` in the TASKS tab (not on the list yet). */
async function createTaskIn(
  tx: LocalTx,
  fields: { title: string; reasonLogId?: string; description?: string | null; mode?: TaskMode },
  folderId: FolderId,
): Promise<Task> {
  const description = fields.description?.trim() ? fields.description.trim() : null;
  const parsed = TaskSchema.safeParse({
    id: uuidv7(),
    title: fields.title,
    description,
    dueDate: null,
    ...(fields.reasonLogId ? { reasonLogId: fields.reasonLogId } : {}),
    ...(fields.mode === "async" ? { mode: "async" } : {}),
  });
  if (!parsed.success || fields.title.includes(";")) throw new ValidationError(taskError(fields.title, description, null));
  const tree = await treeIn(tx);
  const task: Task = { ...parsed.data, folderId, folderRank: rankFor(tree, folderId, "task", null, TOP), folderTop: true };
  await record(tx, { op: "createTask", task });
  return task;
}

/** Put new task cards on top of the PRIORITY list (the last one first), each in a row of its own. Not confirmed. */
async function addOnTop(tx: LocalTx, taskIds: readonly string[]): Promise<void> {
  if (taskIds.length === 0) return;
  const refs = taskIds.map((id): ItemRef => ({ kind: "task", id }));
  const before = await currentRows(tx);
  for (const r of refs) await record(tx, { op: "addTaskToList", taskId: r.id, rank: await topKey(tx) });
  await writeRows(tx, [...[...refs].reverse().map((r) => [r]), ...without(before, ...refs)]);
}

/**
 * The task of every logged activity. An activity that is no task yet becomes
 * one, at the top of its folder in TASKS and on top of the PRIORITY list (a
 * row of its own, not confirmed). A "/" names folders: "journey/metro_travel"
 * finds or makes the folder "journey" (any depth, names ignoring case) and
 * the task "metro_travel" in it; that is the title logged. An activity that
 * is exactly an existing task's title is that task (every task with that
 * title, in any folder: the log links to all of them).
 *
 * LINKS: the log links to its task(s) by id. Reminder cards are never
 * linked. When only a DELETED task has that title, the log links to it and
 * it stays deleted (no new task is made).
 */
async function tasksForActivities(tx: LocalTx, activities: readonly string[]): Promise<Map<string, LoggedAs>> {
  const out = new Map<string, LoggedAs>();
  const made: string[] = [];
  const linkable = (t: Task) => !t.reasonLogId;
  for (const activity of activities) {
    if (out.has(activity)) continue;
    const key = activityKey(activity);
    const exact = (await tx.listTasks()).filter((t) => activityKey(t.title) === key);
    if (exact.length > 0) {
      out.set(activity, loggedAs(activity, exact.filter(linkable)));
      continue;
    }
    const deleted = (await tx.listAllTasks()).filter((t) => t.deletedAt != null && linkable(t) && activityKey(t.title) === key);
    if (deleted.length > 0) {
      out.set(activity, loggedAs(activity, deleted));
      continue;
    }
    const parts = activity.split("/").map((p) => p.trim()).filter(Boolean);
    const title = (parts.at(-1) ?? activity.trim()).slice(0, LIMITS.titleMax);
    let folderId: FolderId = null;
    for (const name of parts.slice(0, -1)) folderId = await folderNamed(tx, name, folderId);
    const found = (await treeIn(tx)).tasks(folderId).find((t) => activityKey(t.title) === activityKey(title));
    if (found) {
      out.set(activity, loggedAs(found.title, linkable(found) ? [found] : []));
      continue;
    }
    const gone = (await tx.listAllTasks()).find(
      (t) => t.deletedAt != null && linkable(t) && (t.folderId ?? null) === folderId && activityKey(t.title) === activityKey(title),
    );
    if (gone) {
      out.set(activity, loggedAs(gone.title, [gone]));
      continue;
    }
    const task = await createTaskIn(tx, { title }, folderId);
    made.push(task.id);
    out.set(activity, loggedAs(task.title, [task]));
  }
  await addOnTop(tx, made);
  return out;
}

/**
 * The log fields that follow from its task: the title logged, the mode (only
 * written when async), the links to its task(s) and a frozen copy of the
 * description (only written when there are any).
 */
const loggedFields = (
  as: LoggedAs | undefined,
  activity: string,
): Pick<LogEntry, "taskTitle"> & Partial<Pick<LogEntry, "mode" | "taskIds" | "taskDescription">> => ({
  taskTitle: (as?.title ?? activity).slice(0, LIMITS.titleMax),
  ...(as?.mode === "async" ? { mode: "async" as const } : {}),
  ...(as && as.taskIds.length > 0 ? { taskIds: as.taskIds } : {}),
  ...(as?.description ? { taskDescription: as.description } : {}),
});

/** "Reason: metro_travel · Sat 5 Dec 10:00–10:30" */
function reminderTitle(log: LogEntry): string {
  const when = log.startMs != null ? `${slotLabel({ startMs: log.startMs, endMs: log.startMs + log.seconds * 1000 })}` : log.day;
  return `Reason: ${log.taskTitle} · ${when}`.slice(0, LIMITS.titleMax);
}

export type ReasonResult = { ok: true } | { ok: false; error: string };

export type AddLogResult = { ok: true; entry: LogEntry } | { ok: false; error: string };
export type AddPiecesResult = { ok: true; entries: LogEntry[] } | { ok: false; error: string };

/**
 * MANUAL logs go exactly where the user puts them on the day's split bar:
 * there is no guessing. Time covered by another log or by the running TIMER
 * is never free.
 */
export class LogActions {
  private readonly deps: Deps;
  constructor(deps: Deps) {
    this.deps = deps;
  }

  /**
   * Save every labeled open piece of `day`'s split bar as a MANUAL log
   * (neighbours with the same activity become one), in one transaction:
   * all or nothing. Refused if any piece is outside the day or no longer free.
   */
  async addPieces(day: Day, segs: readonly Segment[]): Promise<AddPiecesResult> {
    if (!isValidDay(day)) return { ok: false, error: "Invalid day" };
    const result = await this.deps.store.write(async (tx): Promise<AddPiecesResult> => {
      const parsed = piecesToLog(segs, (await tx.listTasks()).map((t) => t.title));
      if (!parsed.ok) return { ok: false, error: parsed.error };
      if (parsed.pieces.length === 0) return { ok: false, error: "Label at least one piece to log it" };
      return this.writePieces(tx, day, parsed.pieces);
    });
    if (result.ok) this.deps.sync.requestSync();
    return result;
  }

  /**
   * One MANUAL log of `seconds` (number or text like "8*60*60") for one
   * activity on `day`, starting exactly at `startMs`.
   */
  async add(day: Day, seconds: number | string, taskTitle: string, startMs: number): Promise<AddLogResult> {
    if (!isValidDay(day)) return { ok: false, error: "Invalid day" };
    const secs = parseSecondsInput(String(seconds));
    if (!secs.ok) return secs;
    const activity = parseActivity(taskTitle, [taskTitle.trim()]);
    if (!activity.ok) return { ok: false, error: activity.error === "Type what you did" ? "Pick a task" : activity.error };
    const piece = { startMs, endMs: startMs + secs.seconds * 1000, activity: activity.activity };
    const result = await this.deps.store.write((tx) => this.writePieces(tx, day, [piece]));
    if (!result.ok) return result;
    this.deps.sync.requestSync();
    return { ok: true, entry: result.entries[0]! };
  }

  private async writePieces(tx: LocalTx, day: Day, pieces: readonly LoggedPiece[]): Promise<AddPiecesResult> {
    const purged = await tx.getPurgedBefore();
    if (purged && day < purged) return { ok: false, error: `Logs before ${purged} were deleted` };
    const bounds = dayBounds(day);
    const { free } = dayLayout(day, await tx.listLogsForDay(day), await tx.getTimerStart());
    for (const p of pieces) {
      if (p.startMs < bounds.start || p.endMs > bounds.end) return { ok: false, error: "A piece is outside this day" };
      if (p.endMs - p.startMs < 1000) return { ok: false, error: "A piece is shorter than a second" };
      if (!fitsInFree(free, { start: p.startMs, end: p.endMs })) {
        return { ok: false, error: "That time is no longer free: try again" };
      }
    }
    const as = await tasksForActivities(tx, pieces.map((p) => p.activity));
    const entries: LogEntry[] = [];
    for (const p of pieces) {
      const entry: LogEntry = {
        id: uuidv7(),
        day,
        seconds: Math.floor((p.endMs - p.startMs) / 1000),
        ...loggedFields(as.get(p.activity), p.activity),
        focus: null,
        deviation: null,
        startMs: p.startMs,
        source: "manual",
      };
      entries.push(await createLogMerged(tx, entry));
    }
    return { ok: true, entries };
  }

  async remove(logId: string): Promise<void> {
    await this.deps.store.write(async (tx) => {
      await record(tx, { op: "deleteLog", logId });
      await dropReminders(tx, [logId]);
    });
    this.deps.sync.requestSync();
  }

  /**
   * The REASON a log deviated from the priority order. Saving it removes
   * the reminder card asking for it. A log deleted meanwhile: its reminder
   * goes, and nothing is saved.
   */
  async setReason(logId: string, reason: string): Promise<ReasonResult> {
    const parsed = ReasonSchema.safeParse(reason);
    if (!parsed.success) return { ok: false, error: reason.trim() ? `A reason can be at most ${REASON_MAX} characters` : "Type a reason" };
    const result = await this.deps.store.write(async (tx): Promise<ReasonResult> => {
      const log = await tx.getLog(logId);
      await dropReminders(tx, [logId]);
      if (!log) return { ok: false, error: "That log was deleted" };
      if (log.reason !== parsed.data) await record(tx, { op: "setLogReason", logId, reason: parsed.data });
      return { ok: true };
    });
    this.deps.sync.requestSync();
    return result;
  }

  /** Delete the reminder cards of a log (e.g. the log was deleted on another device). */
  async clearReminders(logId: string): Promise<void> {
    await this.deps.store.write((tx) => dropReminders(tx, [logId]));
    this.deps.sync.requestSync();
  }

  /**
   * The reason was skipped: a REMINDER card asks for it, in the folder
   * `folderName` (made at the top level if missing) and on top of the
   * PRIORITY list (not confirmed). Once the reason is saved the card goes.
   * Nothing happens if the log has a reason, is gone, or has a reminder already.
   */
  async skipReason(logId: string, folderName: string = REASON_FOLDER_NAME): Promise<void> {
    const made = await this.deps.store.write(async (tx) => {
      const log = await tx.getLog(logId);
      if (!log || log.reason) return false;
      if ((await tx.listTasks()).some((t) => t.reasonLogId === logId)) return false;
      const folderId = await folderNamed(tx, folderName, null);
      const task = await createTaskIn(tx, { title: reminderTitle(log), reasonLogId: logId }, folderId);
      await addOnTop(tx, [task.id]);
      return true;
    });
    if (made) this.deps.sync.requestSync();
  }

  /** Hard-delete every log entry dated before `day` (on all devices). */
  /**
   * Hide past activities from the suggestion chips (logs keep their names).
   * Matched by name ignoring case; logging one again brings it back.
   */
  async hideActivities(names: readonly string[], now = Date.now()): Promise<void> {
    const keys = [...new Set(names.map(activityKey).filter(Boolean))];
    if (keys.length === 0) return;
    await this.deps.store.write(async (tx) => {
      const hidden = await tx.listHidden();
      for (const name of names) {
        const key = activityKey(name);
        if (!keys.includes(key)) continue;
        keys.splice(keys.indexOf(key), 1);
        // A newer hide replaces an older one of the same name.
        for (const h of hidden.filter((x) => activityKey(x.name) === key)) await record(tx, { op: "unhideActivity", hiddenId: h.id });
        await record(tx, { op: "hideActivity", hidden: { id: uuidv7(now), name: name.trim().slice(0, LIMITS.titleMax), hiddenAt: now } });
      }
    });
    this.deps.sync.requestSync();
  }

  /** Show hidden activities among the chips again. */
  async unhideActivities(names: readonly string[]): Promise<void> {
    const keys = new Set(names.map(activityKey));
    await this.deps.store.write(async (tx) => {
      for (const h of await tx.listHidden()) {
        if (keys.has(activityKey(h.name))) await record(tx, { op: "unhideActivity", hiddenId: h.id });
      }
    });
    this.deps.sync.requestSync();
  }

  async purgeBefore(day: Day): Promise<void> {
    const before = DaySchema.safeParse(day);
    if (!before.success) throw new ValidationError("Pick a valid date");
    await this.deps.store.write((tx) => record(tx, { op: "purgeLogsBefore", before: before.data }));
    this.deps.sync.requestSync();
  }
}

// ───────────── TIMER ─────────────

export type TimerLogResult = { ok: true; entries: LogEntry[] } | { ok: false; error: string };

/**
 * ONE TIMER shared by every device: its start is synced (the latest restart
 * wins). ✓ saves the logs AND restarts the count in ONE local transaction:
 * both happen or neither does.
 */
export class TimerActions {
  private readonly deps: Deps;
  constructor(deps: Deps) {
    this.deps = deps;
  }

  /**
   * Make sure a start exists and return it. `legacy` is a start kept by an
   * older version (outside the store); it is adopted once, if the store has
   * none. A start made up here is provisional: the shared one from the
   * server replaces it on the next sync.
   */
  async ensureStart(legacy: number | null, now = Date.now()): Promise<number> {
    const existing = await this.deps.store.timerStart();
    if (existing !== null) return existing;
    const start = await this.deps.store.write(async (tx) => {
      const current = await tx.getTimerStart();
      if (current !== null) return current;
      await tx.setTimerStart(legacy ?? now, legacy === null);
      return legacy ?? now;
    });
    this.deps.sync.requestSync();
    return start;
  }

  /** ✕: log nothing, count from `now` (on every device). */
  async restart(now = Date.now()): Promise<void> {
    await this.deps.store.write((tx) => record(tx, { op: "setTimerStart", startMs: now }));
    this.deps.sync.requestSync();
  }

  /**
   * ✓: log [start, now) as ONE activity (`text` is "Activity;", the ";" may
   * be left out) and restart the count at `now`. See `logSegments`.
   */
  logAndRestart(text: string, now = Date.now()): Promise<TimerLogResult> {
    return this.save((start) => singleSegment(start, now, text), now);
  }

  /**
   * ✓ with the SPLIT BAR: `segs` cut [start, end) into pieces, each labeled
   * or unlogged; the last piece runs on until `now`. Labeled pieces are
   * logged (neighbours with the same activity become one), each split at
   * local midnight and placed on the clock; unlogged ones are dropped. The
   * count restarts at `now`, all in one transaction. Refused if another
   * device restarted the timer meanwhile (the bar would be stale).
   */
  logSegments(segs: readonly Segment[], now = Date.now()): Promise<TimerLogResult> {
    return this.save((start) => {
      if (segs.length === 0 || segs[0]!.start !== start) return null;
      return segs.map((s, i) => (i === segs.length - 1 ? { ...s, end: Math.max(s.end, now) } : s));
    }, now);
  }

  private async save(build: (start: number) => Segment[] | null, now: number): Promise<TimerLogResult> {
    const result = await this.deps.store.write(async (tx): Promise<TimerLogResult> => {
      const titles = (await tx.listTasks()).map((t) => t.title);
      // Read INSIDE the transaction, so the same span is never logged twice from one device.
      const start = (await tx.getTimerStart()) ?? now;
      const segs = build(start);
      if (!segs) return { ok: false, error: "The timer was restarted meanwhile: check the pieces again" };
      if (segs.some((s) => s.end > now)) return { ok: false, error: "A piece is in the future" };
      const parsed = piecesToLog(segs, titles);
      if (!parsed.ok) return { ok: false, error: parsed.error };
      if (parsed.pieces.length === 0) return { ok: false, error: "Type what you did" };
      const parts = parsed.pieces.flatMap((p) => splitByDay(p.startMs, p.endMs).map((d) => ({ ...d, activity: p.activity })));
      if (parts.length === 0) return { ok: false, error: "Less than a second to log" };
      const purged = await tx.getPurgedBefore();
      if (purged && parts.some((p) => p.day < purged)) return { ok: false, error: `Logs before ${purged} were deleted` };
      const as = await tasksForActivities(tx, parsed.pieces.map((p) => p.activity));
      const entries: LogEntry[] = [];
      for (const p of parts) {
        const entry: LogEntry = {
          id: uuidv7(now),
          day: p.day,
          seconds: p.seconds,
          ...loggedFields(as.get(p.activity), p.activity),
          focus: null,
          deviation: null,
          startMs: p.startMs,
          source: "timer",
        };
        entries.push(await createLogMerged(tx, entry));
      }
      await record(tx, { op: "setTimerStart", startMs: now });
      return { ok: true, entries };
    });
    if (result.ok) this.deps.sync.requestSync();
    return result;
  }
}

// ───────────── PHOTO → TASK CARDS ─────────────

/** A card from a photo, as the user confirmed it on the review screen. */
export interface PhotoDraft extends PhotoCard {
  /** TASKS-tab folder it goes in (null or gone = top level). */
  folderId: string | null;
}

export type ImportResult = { ok: true; created: number; restored: number; skipped: number } | { ok: false; error: string };

/** Same card: same title and same description (trimmed; no description = empty). */
const cardKey = (title: string, description: string | null | undefined) => JSON.stringify([title.trim(), (description ?? "").trim()]);

/** What is wrong with a draft, or null. */
export function draftError(d: PhotoCard): string | null {
  if (!d.title.trim()) return "Every card needs a title";
  if (d.title.includes(";")) return "A title cannot contain ';'";
  if (d.title.trim().length > LIMITS.titleMax) return `A title can be at most ${LIMITS.titleMax} characters`;
  if ((d.description ?? "").length > LIMITS.descriptionMax) return `A description can be at most ${LIMITS.descriptionMax} characters`;
  return null;
}

export class PhotoActions {
  private readonly deps: Deps;
  constructor(deps: Deps) {
    this.deps = deps;
  }

  /**
   * Add the confirmed cards, in ONE transaction (all or nothing), keeping
   * the paper's order: the first card ends up on top, both in its TASKS
   * folder and on the PRIORITY list, where each card is a row of its own
   * (not confirmed). In the same folder, a card that is exactly a live task
   * (title and description) is dropped silently; one that is exactly a
   * DELETED task brings that task back instead.
   */
  async importCards(drafts: readonly PhotoDraft[]): Promise<ImportResult> {
    for (const d of drafts) {
      const err = draftError(d);
      if (err) return { ok: false, error: err };
    }
    const result = await this.deps.store.write(async (tx): Promise<ImportResult> => {
      const live = await tx.listTasks();
      const all = await tx.listAllTasks();
      const liveFolders = new Set((await tx.listFolders()).map((f) => f.id));
      const onTop: string[] = []; // last = first card of the paper
      let created = 0;
      let restored = 0;
      let skipped = 0;
      // A card repeated in the batch (same folder): the first one, in paper order, is kept.
      const seen = new Set<string>();
      const unique = drafts
        .map((d) => ({ ...d, folderId: d.folderId && liveFolders.has(d.folderId) ? d.folderId : null, title: d.title.trim() }))
        .filter((d) => {
          const k = `${d.folderId}|${cardKey(d.title, d.description)}`;
          if (seen.has(k)) {
            skipped++;
            return false;
          }
          seen.add(k);
          return true;
        });
      // Last card first: each new task goes to the TOP of its folder, so the first card ends up highest.
      for (const d of [...unique].reverse()) {
        const { folderId, title } = d;
        const key = cardKey(title, d.description);
        const here = (t: Task) => (t.folderId ?? null) === folderId && !t.reasonLogId && cardKey(t.title, t.description) === key;
        if (live.some(here)) {
          skipped++;
          continue;
        }
        const gone = all.find((t) => t.deletedAt != null && here(t));
        if (gone) {
          await restoreTaskIn(tx, gone);
          onTop.push(gone.id);
          restored++;
          continue;
        }
        const task = await createTaskIn(tx, { title, description: d.description, mode: d.mode }, folderId);
        onTop.push(task.id);
        created++;
      }
      await addOnTop(tx, onTop);
      return { ok: true, created, restored, skipped };
    });
    if (result.ok && result.created + result.restored > 0) this.deps.sync.requestSync();
    return result;
  }
}
