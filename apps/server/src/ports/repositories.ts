/**
 * Persistence ports. Use cases depend on THESE interfaces, never on SQLite
 * (Dependency Inversion). Each interface covers one aggregate (Interface
 * Segregation), so a handler that only touches logs only sees LogRepository.
 *
 * ISOLATION RULE: every method that reads or writes user data takes `userId`
 * as its first argument. There is no way to call a repository "for all users".
 */
import type { Day, Flow, FlowFollow, Folder, LogEntry, Placement, HiddenActivity, PrioritySlot, PrioritySnapshot, Task, TaskMode, TaskNote, TaskPatch } from "@pm/shared";

export interface UserRecord {
  id: string;
  username: string;
  passwordHash: string;
  purgedBefore: Day | null;
  /** Start of the one shared TIMER (epoch ms), null until a device sets it. */
  timerStart?: number | null;
  /** Last monthly clean-up of orphaned deleted tasks (epoch ms), null = never. */
  orphansCleanedAt?: number | null;
}

export interface UserRepository {
  findByUsername(username: string): Promise<UserRecord | null>;
  findById(userId: string): Promise<UserRecord | null>;
  /** Throws UsernameTakenError if the username exists. */
  insert(user: UserRecord): Promise<void>;
  setPurgedBefore(userId: string, day: Day): Promise<void>;
  /** timer_start = max(timer_start, startMs): the latest restart wins, in any arrival order. */
  raiseTimerStart(userId: string, startMs: number): Promise<void>;
  /** Users whose orphan clean-up last ran before `before` (or never). Housekeeping only. */
  listOrphanCleanupDue(before: number): Promise<string[]>;
  setOrphansCleanedAt(userId: string, ms: number): Promise<void>;
}

export interface SessionRecord {
  tokenHash: string;
  userId: string;
  expiresAt: number; // unix ms
  /** First sign-in (unix ms); missing on sessions from older versions. */
  createdAt?: number | null;
}

/** What the server remembers about the DEVICE behind a session (all optional: unknown until seen). */
export interface DeviceActivity {
  lastSeenAt: number;
  lastSyncAt: number;
  userAgent: string | null;
  appVersion: string | null;
  lastPushed: number;
  lastPulled: number;
  lastError: string | null;
  lastErrorAt: number | null;
}

export interface SessionRepository {
  insert(session: SessionRecord): Promise<void>;
  /** Returns the session only if it exists and has not expired. */
  findValid(tokenHash: string, nowMs: number): Promise<SessionRecord | null>;
  setExpiry(tokenHash: string, expiresAt: number): Promise<void>;
  delete(tokenHash: string): Promise<void>;
  deleteExpired(nowMs: number): Promise<number>;
  /** Update what is known about the device behind this session (only the fields given). */
  recordDevice(tokenHash: string, activity: Partial<DeviceActivity>): Promise<void>;
}

export interface TaskRepository {
  get(userId: string, id: string): Promise<Task | null>;
  getMany(userId: string, ids: readonly string[]): Promise<Task[]>;
  listAll(userId: string): Promise<Task[]>;
  insert(userId: string, task: Task): Promise<void>;
  update(userId: string, id: string, patch: TaskPatch): Promise<void>;
  /** Where the task sits in the TASKS tab (null = top level) and its order there. */
  setFolder(userId: string, id: string, folderId: string | null, folderRank: string, folderTop: boolean): Promise<void>;
  /** The task's flowchart (null = none). */
  setFlow(userId: string, id: string, flow: Flow | null): Promise<void>;
  /** Where the user is when following it (null = at the start). */
  setFollow(userId: string, id: string, follow: FlowFollow | null): Promise<void>;
  /** Sync or async. */
  setMode(userId: string, id: string, mode: TaskMode): Promise<void>;
  /** Soft-deleted at (epoch ms), null = restored. */
  setDeletedAt(userId: string, id: string, deletedAt: number | null): Promise<void>;
  /** Its diary entries (empty = none). */
  setNotes(userId: string, id: string, notes: readonly TaskNote[]): Promise<void>;
  /** Every soft-deleted task. */
  listDeleted(userId: string): Promise<Task[]>;
  delete(userId: string, id: string): Promise<void>;
}

export interface FolderRepository {
  get(userId: string, id: string): Promise<Folder | null>;
  getMany(userId: string, ids: readonly string[]): Promise<Folder[]>;
  listAll(userId: string): Promise<Folder[]>;
  insert(userId: string, folder: Folder): Promise<void>;
  rename(userId: string, id: string, name: string): Promise<void>;
  move(userId: string, id: string, parentId: string | null, rank: string, top: boolean): Promise<void>;
  setPriority(userId: string, id: string, priority: number | null): Promise<void>;
  /** On the PRIORITY list at `rank` (null = off it, typed rank cleared too). */
  setListRank(userId: string, id: string, rank: string | null): Promise<void>;
  setListUserRank(userId: string, id: string, userRank: number | null): Promise<void>;
  /** Erase every rank typed on folder blocks; returns the folder ids that had one. */
  clearListUserRanks(userId: string): Promise<string[]>;
  /** Soft-deleted at (epoch ms), null = restored. */
  setDeletedAt(userId: string, id: string, deletedAt: number | null): Promise<void>;
  delete(userId: string, id: string): Promise<void>;
}

export interface PlacementRepository {
  get(userId: string, taskId: string): Promise<Placement | null>;
  getMany(userId: string, taskIds: readonly string[]): Promise<Placement[]>;
  listAll(userId: string): Promise<Placement[]>;
  insert(userId: string, placement: Placement): Promise<void>;
  setRank(userId: string, taskId: string, rank: string): Promise<void>;
  setQueuedAt(userId: string, taskId: string, queuedAt: number | null): Promise<void>;
  setUserRank(userId: string, taskId: string, userRank: number | null): Promise<void>;
  setOwnRank(userId: string, taskId: string, ownRank: boolean): Promise<void>;
  /** The PRIORITY row the card shares with other async cards (null = its own). */
  setRowId(userId: string, taskId: string, rowId: string | null): Promise<void>;
  /** Erase every typed card rank; returns the task ids that had one. */
  clearUserRanks(userId: string): Promise<string[]>;
  delete(userId: string, taskId: string): Promise<void>;
}

export interface LogRepository {
  get(userId: string, id: string): Promise<LogEntry | null>;
  getMany(userId: string, ids: readonly string[]): Promise<LogEntry[]>;
  listAll(userId: string): Promise<LogEntry[]>;
  insert(userId: string, entry: LogEntry): Promise<void>;
  /** Why the log deviated (null = none). */
  setReason(userId: string, id: string, reason: string | null): Promise<void>;
  delete(userId: string, id: string): Promise<void>;
  /** Logs of `day` that have a start time (placed on the clock). */
  listTimedForDay(userId: string, day: Day): Promise<LogEntry[]>;
  /** Hard-deletes logs with day < `before` and returns their ids. */
  deleteBefore(userId: string, before: Day): Promise<string[]>;
  /** Every task id some log links to. */
  linkedTaskIds(userId: string): Promise<Set<string>>;
}

export interface PriorityHistoryRepository {
  get(userId: string, id: string): Promise<PrioritySnapshot | null>;
  getMany(userId: string, ids: readonly string[]): Promise<PrioritySnapshot[]>;
  listAll(userId: string): Promise<PrioritySnapshot[]>;
  insert(userId: string, snapshot: PrioritySnapshot): Promise<void>;
}

/** SCHEDULED priority lists, written whole. */
export interface SlotRepository {
  get(userId: string, id: string): Promise<PrioritySlot | null>;
  getMany(userId: string, ids: readonly string[]): Promise<PrioritySlot[]>;
  listAll(userId: string): Promise<PrioritySlot[]>;
  put(userId: string, slot: PrioritySlot): Promise<void>;
  delete(userId: string, id: string): Promise<void>;
}

/** Past activities hidden from the suggestion chips. */
export interface HiddenActivityRepository {
  get(userId: string, id: string): Promise<HiddenActivity | null>;
  getMany(userId: string, ids: readonly string[]): Promise<HiddenActivity[]>;
  listAll(userId: string): Promise<HiddenActivity[]>;
  put(userId: string, hidden: HiddenActivity): Promise<void>;
  delete(userId: string, id: string): Promise<void>;
}

/** "timer" rows only bump the cursor (row id = user id); the value travels in every pull. */
export type SyncedTable = "tasks" | "placements" | "log_entries" | "priority_history" | "timer" | "folders" | "priority_slots" | "hidden_activities";
export type ChangeOpKind = "upsert" | "delete";

export interface ChangeLogEntry {
  seq: number;
  table: SyncedTable;
  rowId: string;
  op: ChangeOpKind;
}

/** Server-only history of "row X changed / was deleted" (no content). */
export interface ChangeLogRepository {
  append(userId: string, table: SyncedTable, rowId: string, op: ChangeOpKind, nowMs: number): Promise<number>;
  listAfter(userId: string, cursor: number, limit: number): Promise<ChangeLogEntry[]>;
  /** True if the most recent retained entry for this row is a delete. */
  wasDeleted(userId: string, table: SyncedTable, rowId: string): Promise<boolean>;
  /** Highest seq ever issued (0 if none). */
  currentSeq(): Promise<number>;
  /** Every seq <= floor has been cleaned up; a cursor below it missed history. */
  floor(): Promise<number>;
  /** Deletes the oldest entries created before `cutoffMs`; returns how many. */
  deleteOlderThan(cutoffMs: number): Promise<number>;
}

/** Everything a use case may touch inside one transaction. */
export interface Repositories {
  users: UserRepository;
  sessions: SessionRepository;
  tasks: TaskRepository;
  placements: PlacementRepository;
  logs: LogRepository;
  priorityHistory: PriorityHistoryRepository;
  folders: FolderRepository;
  slots: SlotRepository;
  hiddenActivities: HiddenActivityRepository;
  changeLog: ChangeLogRepository;
}
