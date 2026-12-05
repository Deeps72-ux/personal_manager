/**
 * A task's NOTES view (4th tab of its window):
 *   - DESCRIPTION: the one place it is written (cards no longer show it);
 *     saved as you type (shortly after), and when you leave the field;
 *   - DIARY: dated entries, newest first. Add, edit, delete; synced like
 *     everything else.
 */
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { LIMITS, type Task, type TaskNote } from "@pm/shared";
import { useServices } from "./services.tsx";

const SAVE_MS = 800;
const stamp = (ms: number) => new Date(ms).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function NotesView({ task }: { task: Task }) {
  return (
    <div className="notes-view">
      <DescriptionField task={task} />
      <Diary task={task} />
    </div>
  );
}

function DescriptionField({ task }: { task: Task }) {
  const { tasks } = useServices();
  const [text, setText] = useState(task.description ?? "");
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirty = useRef(false);

  const save = useCallback(
    (value: string) => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      dirty.current = false;
      tasks.setDescription(task.id, value).then(
        () => setError(null),
        (err: unknown) => setError(errText(err)),
      );
    },
    [tasks, task.id],
  );

  // Changed on another device while not being edited here: show it.
  useEffect(() => {
    if (!dirty.current) setText(task.description ?? "");
  }, [task.description]);

  // Leaving the view saves what is left.
  const latest = useRef(text);
  latest.current = text;
  useEffect(
    () => () => {
      if (dirty.current) save(latest.current);
    },
    [save],
  );

  return (
    <section className="panel notes-desc">
      <label>
        <span className="notes-label">Description</span>
        <textarea
          value={text}
          rows={4}
          maxLength={LIMITS.descriptionMax}
          placeholder="What is this task about?"
          onChange={(e) => {
            const v = e.target.value;
            setText(v);
            dirty.current = true;
            if (timer.current) clearTimeout(timer.current);
            timer.current = setTimeout(() => save(v), SAVE_MS);
          }}
          onBlur={() => dirty.current && save(text)}
        />
      </label>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function Diary({ task }: { task: Task }) {
  const { tasks } = useServices();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const notes = [...(task.notes ?? [])].reverse(); // newest first

  const add = async () => {
    if (!text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await tasks.addNote(task.id, text);
      setText("");
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void add();
    }
  };

  return (
    <section className="panel notes-diary" aria-label="Diary">
      <span className="notes-label">Diary</span>
      <div className="notes-new">
        <textarea
          aria-label="New diary entry"
          value={text}
          rows={3}
          maxLength={LIMITS.descriptionMax}
          placeholder="Write anything about this task: progress, ideas, blockers…"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
        />
        <button className="primary" disabled={busy || !text.trim()} onClick={() => void add()}>
          Add entry
        </button>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {notes.length === 0 ? (
        <p className="hint">No entries yet. Each one is saved with its date and time.</p>
      ) : (
        <ol className="notes-list">
          {notes.map((n) => (
            <DiaryEntry key={n.id} taskId={task.id} note={n} />
          ))}
        </ol>
      )}
    </section>
  );
}

function DiaryEntry({ taskId, note }: { taskId: string; note: TaskNote }) {
  const { tasks } = useServices();
  const [editing, setEditing] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    if (editing === null) return;
    try {
      await tasks.editNote(taskId, note.id, editing);
      setEditing(null);
      setError(null);
    } catch (err) {
      setError(errText(err));
    }
  };

  return (
    <li className="note">
      <div className="note-head">
        <time dateTime={new Date(note.atMs).toISOString()}>{stamp(note.atMs)}</time>
        {note.editedMs != null && <span className="muted" title={`Edited ${stamp(note.editedMs)}`}> · edited</span>}
        <span className="grow" />
        {editing === null && !confirm && (
          <>
            <button className="ghost small" onClick={() => setEditing(note.text)}>
              Edit
            </button>
            <button className="ghost small" onClick={() => setConfirm(true)}>
              Delete
            </button>
          </>
        )}
        {confirm && (
          <>
            <span>Delete this entry?</span>
            <button className="danger small" onClick={() => void tasks.deleteNote(taskId, note.id)}>
              Delete
            </button>
            <button className="ghost small" onClick={() => setConfirm(false)}>
              Keep
            </button>
          </>
        )}
      </div>
      {editing === null ? (
        <p className="note-text">{note.text}</p>
      ) : (
        <div className="note-edit">
          <textarea aria-label="Edit entry" value={editing} rows={3} maxLength={LIMITS.descriptionMax} onChange={(e) => setEditing(e.target.value)} />
          <div className="row">
            <button className="primary small" disabled={!editing.trim()} onClick={() => void save()}>
              Save
            </button>
            <button className="ghost small" onClick={() => (setEditing(null), setError(null))}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}
