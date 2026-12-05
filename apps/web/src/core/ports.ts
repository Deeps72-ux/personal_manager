/**
 * Client ports. The core (use cases + SyncEngine) depends only on these;
 * React, IndexedDB, fetch and SSE are adapters plugged in by main.tsx.
 */
import type {
  AuthResponse,
  Change,
  Credentials,
  Day,
  Folder,
  LogEntry,
  PhotoCard,
  Placement,
  PrioritySlot,
  HiddenActivity,
  PrioritySnapshot,
  PullResponse,
  PushResponse,
  Task,
  User,
} from "@pm/shared";

// ───────────── local database (offline copy + outbox) ─────────────

/** Operations allowed inside one atomic local transaction. */
export interface LocalTx {
  getTask(id: string): Promise<Task | undefined>;
  putTask(task: Task): Promise<void>;
  deleteTask(id: string): Promise<void>;
  /** LIVE tasks only: soft-deleted ones are left out. */
  listTasks(): Promise<Task[]>;
  /** Every task, soft-deleted ones included. */
  listAllTasks(): Promise<Task[]>;

  getPlacement(taskId: string): Promise<Placement | undefined>;
  putPlacement(p: Placement): Promise<void>;
  deletePlacement(taskId: string): Promise<void>;
  listPlacements(): Promise<Placement[]>;

  getFolder(id: string): Promise<Folder | undefined>;
  putFolder(folder: Folder): Promise<void>;
  deleteFolder(id: string): Promise<void>;
  /** LIVE folders only: soft-deleted ones are left out. */
  listFolders(): Promise<Folder[]>;
  /** Every folder, soft-deleted ones included. */
  listAllFolders(): Promise<Folder[]>;

  getLog(id: string): Promise<LogEntry | undefined>;
  putLog(entry: LogEntry): Promise<void>;
  deleteLog(id: string): Promise<void>;
  deleteLogsBefore(day: Day): Promise<void>;
  listLogsForDay(day: Day): Promise<LogEntry[]>;

  putSnapshot(s: PrioritySnapshot): Promise<void>;
  /** PRIORITY HISTORY, oldest first. */
  listHistory(): Promise<PrioritySnapshot[]>;

  getSlot(id: string): Promise<PrioritySlot | undefined>;
  putSlot(slot: PrioritySlot): Promise<void>;
  deleteSlot(id: string): Promise<void>;
  /** SCHEDULED priority lists, by start. */
  listSlots(): Promise<PrioritySlot[]>;

  putHidden(h: HiddenActivity): Promise<void>;
  deleteHidden(id: string): Promise<void>;
  listHidden(): Promise<HiddenActivity[]>;

  /** Append to the outbox (changes not yet accepted by the server). */
  enqueue(change: Change): Promise<void>;
  listOutbox(): Promise<Change[]>;

  setCursor(cursor: number): Promise<void>;
  getPurgedBefore(): Promise<Day | null>;
  setPurgedBefore(day: Day | null): Promise<void>;
  /** Remove all synced rows (tasks, placements, folders, logs, history, slots, hidden). Outbox is kept. */
  clearSynced(): Promise<void>;

  /**
   * Start of the one shared TIMER (epoch ms), this device's copy. Kept by
   * clearSynced. `provisional`: made up on this device before it ever heard
   * from the server, so the server's value replaces it.
   */
  getTimerStart(): Promise<number | null>;
  setTimerStart(ms: number, provisional?: boolean): Promise<void>;
  isTimerProvisional(): Promise<boolean>;
}

export interface LocalStore {
  /** Run `fn` atomically; listeners are notified after it commits. */
  write<T>(fn: (tx: LocalTx) => Promise<T>): Promise<T>;

  /** LIVE tasks only (soft-deleted ones left out). */
  listTasks(): Promise<Task[]>;
  /** Every task, soft-deleted ones included (logs link to those too). */
  listAllTasks(): Promise<Task[]>;
  listPlacements(): Promise<Placement[]>;
  /** LIVE folders only (soft-deleted ones left out). */
  listFolders(): Promise<Folder[]>;
  /** Every folder, soft-deleted ones included. */
  listAllFolders(): Promise<Folder[]>;
  listLogsForDay(day: Day): Promise<LogEntry[]>;
  getLog(id: string): Promise<LogEntry | undefined>;
  /** Inclusive range, sorted by day. */
  listLogsBetween(from: Day, to: Day): Promise<LogEntry[]>;
  /** PRIORITY HISTORY, oldest first. */
  listHistory(): Promise<PrioritySnapshot[]>;

  /** SCHEDULED priority lists, by start. */
  listSlots(): Promise<PrioritySlot[]>;

  /** Past activities hidden from the suggestion chips. */
  listHidden(): Promise<HiddenActivity[]>;

  listOutbox(): Promise<Change[]>;
  removeFromOutbox(changeIds: readonly string[]): Promise<void>;
  cursor(): Promise<number>;
  purgedBefore(): Promise<Day | null>;
  timerStart(): Promise<number | null>;

  /** Delete everything (used on sign-out / switching user). */
  wipe(): Promise<void>;

  /** Called after every committed write (from this tab or another tab). */
  subscribe(listener: () => void): () => void;
}

export interface Session {
  token: string;
  user: User;
}

export interface SessionStore {
  load(): Promise<Session | null>;
  /** Saves the session and records its user as the owner of local data. */
  save(session: Session): Promise<void>;
  /** Forget the token (expired) but remember whose data is on this device. */
  clearToken(): Promise<void>;
  /** User id that owns the local data, even after the token expired. */
  owner(): Promise<string | null>;
  /** Forget everything (sign-out). */
  clear(): Promise<void>;
}

// ───────────── server ─────────────

export interface RemoteApi {
  signUp(credentials: Credentials): Promise<AuthResponse>;
  signIn(credentials: Credentials): Promise<AuthResponse>;
  signOut(): Promise<void>;
  push(changes: readonly Change[]): Promise<PushResponse>;
  pull(cursor: number): Promise<PullResponse>;
}

export type RealtimeStatus = "connecting" | "open" | "closed" | "unauthorized";

/** Live "something changed" signal (SSE). Returns a disconnect function. */
export interface RealtimeChannel {
  connect(handlers: { onChanged(cursor: number): void; onStatus?(status: RealtimeStatus): void }): () => void;
}

/** Reads a photo of a handwritten list into draft cards (on the server, with a local model). */
export interface PhotoReaderApi {
  readPhoto(imageBase64: string): Promise<PhotoCard[]>;
}

/**
 * One photo waiting to be read, being read, or read (its draft cards wait
 * for the review screen). Kept ON THIS DEVICE only, never synced. The photo
 * itself (`image`) is dropped as soon as it has been read.
 */
export interface PhotoJob {
  id: string;
  /** When it was taken / picked (epoch ms): photos are read in this order. */
  createdAt: number;
  status: "waiting" | "reading" | "read" | "failed";
  /** The shrunk photo, base64 JPEG; "" once read. */
  image: string;
  /** The draft cards, once read. */
  cards?: PhotoCard[];
  /** Why it failed (status "failed"). */
  error?: string;
}

/** Where photo jobs are kept on this device. */
export interface PhotoJobStore {
  listPhotoJobs(): Promise<PhotoJob[]>;
  putPhotoJob(job: PhotoJob): Promise<void>;
  deletePhotoJobs(ids: readonly string[]): Promise<void>;
  /** Called after every change to the jobs. */
  subscribe(listener: () => void): () => void;
}

// ───────────── misc ─────────────

/** Lets use cases say "there is something new to sync" without knowing the SyncEngine. */
export interface SyncTrigger {
  requestSync(): void;
}

export interface SpreadsheetWriter {
  /** `deviation(e)`: the log's DEVIATION in percent, null when not scored. */
  writeLog(entries: readonly LogEntry[], deviation: (e: LogEntry) => number | null): Promise<Blob>;
}

export interface FileSaver {
  save(blob: Blob, fileName: string): void;
}
