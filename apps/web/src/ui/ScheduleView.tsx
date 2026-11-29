import { useEffect, useState, type FormEvent } from "react";
import type { PlanList } from "@pm/shared";
import { slotLabel } from "../core/actions.ts";
import { pad2 } from "../core/views.ts";
import { XIcon } from "./icons.tsx";
import { useLive, useServices } from "./services.tsx";

const toDateInput = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};
const toTimeInput = (t: number) => {
  const d = new Date(t);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};
/** Local date + time → epoch ms (NaN if either is missing). */
const at = (date: string, time: string): number => {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  if (!y || !m || !d || hh === undefined || mm === undefined || Number.isNaN(hh) || Number.isNaN(mm)) return NaN;
  return new Date(y, m - 1, d, hh, mm).getTime();
};
/** The end on the start's day, or the next day when it is not after the start (a slot over midnight). */
const endAfter = (start: number, time: string): number => {
  if (Number.isNaN(start)) return NaN;
  let end = at(toDateInput(start), time);
  if (end <= start) end = new Date(end).setDate(new Date(end).getDate() + 1);
  return end;
};

/**
 * What the schedule window does:
 *   - shown: schedule the list shown in PRIORITY (the schedule icon there);
 *   - new:   schedule a past list again (LOG → a day → Priority);
 *   - edit:  change an upcoming slot's date and times, or delete it (its
 *            list stays as it was; to change what's in it, delete it and
 *            schedule a new one).
 * Scheduled lists show only in the LOG calendar (a day → Priority).
 */
export type ScheduleStart = { kind: "shown" } | { kind: "new"; list: PlanList } | { kind: "edit"; slotId: string };

/** A small window: a date, a start time and an end time. */
export function ScheduleDialog({ start, onClose, onDone }: { start: ScheduleStart; onClose: () => void; onDone?: () => void }) {
  const { slots: actions } = useServices();
  const slots = useLive((s) => s.store.listSlots(), []);
  const slot = start.kind === "edit" ? slots?.find((s) => s.id === start.slotId) : undefined;
  const [form, setForm] = useState<{ date: string; from: string; to: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [askDelete, setAskDelete] = useState(false);
  const now = Date.now();

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Once the data is here: the slot's own times, or the next quarter hour for an hour.
  if (form === null && slots !== undefined) {
    if (slot) setForm({ date: toDateInput(slot.startMs), from: toTimeInput(slot.startMs), to: toTimeInput(slot.endMs) });
    else {
      const t = Math.ceil((now + 60_000) / 900_000) * 900_000;
      setForm({ date: toDateInput(t), from: toTimeInput(t), to: toTimeInput(t + 3_600_000) });
    }
  }
  if (!form) return null;
  const gone = start.kind === "edit" && !slot;
  const running = !!slot && slot.startMs <= now;
  const set = (patch: Partial<typeof form>) => {
    setForm({ ...form, ...patch });
    setError(null);
  };

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      onDone?.();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const save = (e: FormEvent) => {
    e.preventDefault();
    const startMs = running ? slot.startMs : at(form.date, form.from);
    const endMs = endAfter(startMs, form.to);
    if (start.kind === "shown") void run(() => actions.scheduleShown(startMs, endMs));
    else if (start.kind === "new") void run(() => actions.save({ startMs, endMs, entries: start.list.entries }));
    else if (slot) void run(() => actions.save({ id: slot.id, startMs, endMs }));
  };

  const title = start.kind === "edit" ? "Scheduled list" : "Schedule this list";
  return (
    <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal schedule-modal" role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="icon" aria-label="Close" onClick={onClose}>
            <XIcon />
          </button>
        </div>
        {gone ? (
          <p className="empty">That scheduled list was deleted.</p>
        ) : (
          <form className="slot-editor" onSubmit={save}>
            {slot && (
              <p className="slot-when">
                {slotLabel(slot)} · {slot.list.entries.length} item{slot.list.entries.length === 1 ? "" : "s"}
                {slot.list.entries[0] ? ` · #1 ${slot.list.entries[0].title}` : ""}
              </p>
            )}
            <div className="slot-times">
              <label>
                Date
                <input type="date" value={form.date} disabled={running} onChange={(e) => set({ date: e.target.value })} required />
              </label>
              <label>
                From
                <input type="time" value={form.from} disabled={running} onChange={(e) => set({ from: e.target.value })} required />
              </label>
              <label>
                To
                <input type="time" value={form.to} onChange={(e) => set({ to: e.target.value })} required />
              </label>
            </div>
            <p className="hint">
              {running
                ? "Running now: only its end can change."
                : start.kind === "shown"
                  ? "The list shown is saved for this time; no ✓ needed. Priority then goes back to the list in force now. At the end, the list from before comes back. An end earlier than the start means the next day."
                  : "At its start it becomes your list; at its end the list from before comes back. An end earlier than the start means the next day."}
            </p>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            {askDelete ? (
              <div className="row slot-buttons">
                <span>Delete this scheduled list?</span>
                <button type="button" className="danger small" disabled={busy} onClick={() => slot && void run(() => actions.remove(slot.id))}>
                  Delete
                </button>
                <button type="button" className="ghost small" onClick={() => setAskDelete(false)}>
                  Keep
                </button>
              </div>
            ) : (
              <div className="row slot-buttons">
                <button type="submit" className="primary" disabled={busy}>
                  {start.kind === "edit" ? "Save" : "Schedule"}
                </button>
                {slot && !running && (
                  <button type="button" className="ghost danger-text" onClick={() => setAskDelete(true)}>
                    Delete
                  </button>
                )}
                <button type="button" className="ghost" onClick={onClose}>
                  Cancel
                </button>
              </div>
            )}
          </form>
        )}
      </div>
    </div>
  );
}
