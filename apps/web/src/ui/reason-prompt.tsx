import { createContext, useCallback, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { effectiveHistory, formatPercent, REASON_MAX, type LogEntry } from "@pm/shared";
import { activityFolders } from "../core/folders.ts";
import { logDeviation, needsReason } from "../core/insights.ts";
import { pad2 } from "../core/views.ts";
import { CheckIcon, XIcon } from "./icons.tsx";
import { useServices } from "./services.tsx";

/**
 * Asks WHY a log deviated from the priority order.
 *   ask(entries)  right after logging (TIMER ✓ or LOG save): one question per
 *                 log that deviated, never blocking (the logs are saved already).
 *   askFor(id)    one log, whatever its deviation (a reminder card, the LOG entry).
 * Skipping (Skip, Esc, a tap outside) leaves a REMINDER card in Tasks and on
 * the priority list; saving the reason removes it.
 */
interface ReasonPrompt {
  ask(entries: readonly LogEntry[]): Promise<void>;
  askFor(logId: string): void;
}

const Ctx = createContext<ReasonPrompt | null>(null);

/** The prompt, or null outside the app shell (e.g. a card shown on its own). */
export const useOptionalReasonPrompt = (): ReasonPrompt | null => useContext(Ctx);

export function useReasonPrompt(): ReasonPrompt {
  const r = useContext(Ctx);
  if (!r) throw new Error("ReasonPromptProvider missing");
  return r;
}

/** What one question is about. */
interface Ask {
  logId: string;
  /** From a reminder or the LOG: skipping makes no new reminder. */
  direct: boolean;
}

export function ReasonPromptProvider({ children }: { children: ReactNode }) {
  const { store, config } = useServices();
  const [queue, setQueue] = useState<Ask[]>([]);

  const ask = useCallback(
    async (entries: readonly LogEntry[]) => {
      // The limit comes from the server (app config); until this device has it, nobody is asked.
      const limit = config?.current?.deviation.thresholdPercent;
      if (entries.length === 0 || limit === undefined) return;
      const [raw, slots, folders, tasks] = await Promise.all([store.listHistory(), store.listSlots(), store.listFolders(), store.listTasks()]);
      const history = effectiveHistory(raw, slots);
      const foldersOf = activityFolders(folders, tasks);
      const due = entries.filter((e) => needsReason(e, history, foldersOf, limit));
      if (due.length === 0) return;
      setQueue((q) => [...q, ...due.filter((e) => !q.some((a) => a.logId === e.id)).map((e) => ({ logId: e.id, direct: false }))]);
    },
    [store, config],
  );
  const askFor = useCallback((logId: string) => setQueue((q) => (q.some((a) => a.logId === logId) ? q : [{ logId, direct: true }, ...q])), []);

  const next = () => setQueue((q) => q.slice(1));
  const current = queue[0];
  return (
    <Ctx.Provider value={{ ask, askFor }}>
      {children}
      {current && <ReasonDialog key={current.logId} ask={current} left={queue.length - 1} onDone={next} />}
    </Ctx.Provider>
  );
}

const clock = (t: number) => {
  const d = new Date(t);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};

function ReasonDialog({ ask, left, onDone }: { ask: Ask; left: number; onDone: () => void }) {
  const { store, logs } = useServices();
  // undefined: loading; null: the log is gone.
  const [log, setLog] = useState<LogEntry | null | undefined>(undefined);
  const [deviation, setDeviation] = useState<number | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const e = (await store.getLog(ask.logId)) ?? null;
      const [raw, slots, folders, tasks] = await Promise.all([store.listHistory(), store.listSlots(), store.listFolders(), store.listTasks()]);
      if (!alive) return;
      setLog(e);
      setText(e?.reason ?? "");
      setDeviation(e ? logDeviation(e, effectiveHistory(raw, slots), activityFolders(folders, tasks)) : null);
    })();
    return () => {
      alive = false;
    };
  }, [store, ask.logId]);

  useEffect(() => {
    if (log) input.current?.focus();
  }, [log]);

  /** Skip: no reason now; a reminder card asks again later. */
  const skip = () => {
    if (busy) return;
    if (log && !log.reason && !ask.direct) void logs.skipReason(log.id).catch((err: unknown) => console.error(err));
    onDone();
  };

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => e.key === "Escape" && skip();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const r = await logs.setReason(ask.logId, text);
      if (r.ok) onDone();
      else setError(r.error);
    } catch (err) {
      console.error(err);
      setError("Could not save, try again");
    } finally {
      setBusy(false);
    }
  };

  const span = log?.startMs != null ? `${clock(log.startMs)}–${clock(log.startMs + log.seconds * 1000)}` : log?.day;
  return (
    <div className="modal-backdrop reason-backdrop" onClick={(e) => e.target === e.currentTarget && skip()}>
      <div className="modal reason-modal" role="dialog" aria-modal="true" aria-label="Reason for the deviation">
        <div className="modal-head">
          <h2>Why the deviation?</h2>
          <button className="icon" aria-label="Skip for now" title="Skip (a reminder card is left in Tasks)" onClick={skip}>
            <XIcon />
          </button>
        </div>
        {log === undefined ? null : log === null ? (
          <>
            <p className="hint">That log was deleted, so there is nothing to explain.</p>
            <div className="row">
              <button
                type="button"
                className="primary small"
                onClick={() => {
                  void logs.clearReminders(ask.logId).catch((err: unknown) => console.error(err));
                  onDone();
                }}
              >
                Remove the reminder
              </button>
            </div>
          </>
        ) : (
          <form className="reason-form" onSubmit={(e) => void save(e)} noValidate>
            <p className="reason-what">
              <strong>{log.taskTitle}</strong>
              <span className="muted">
                {" "}
                · {span}
                {deviation !== null && <> · deviation {formatPercent(deviation)}</>}
              </span>
            </p>
            <div className="reason-bar">
              <input
                ref={input}
                value={text}
                maxLength={REASON_MAX}
                onChange={(e) => {
                  setText(e.target.value);
                  setError(null);
                }}
                placeholder="Type the reason, e.g. urgent call from the bank"
                aria-label="Reason for the deviation"
              />
              <button className="primary reason-ok" aria-label="Save the reason" disabled={busy || !text.trim()}>
                <CheckIcon />
              </button>
            </div>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <p className="hint">
              {ask.direct ? "Esc or ✕ closes without changing anything." : "Skip (✕ or Esc) and a reminder card waits in Tasks and on top of your list."}
              {left > 0 && ` ${left} more after this one.`}
            </p>
          </form>
        )}
      </div>
    </div>
  );
}
