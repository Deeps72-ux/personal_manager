import { useState } from "react";
import type { Task } from "@pm/shared";
import { modeOf } from "../core/views.ts";
import { useServices } from "./services.tsx";

/** Keep a press on a card's button from starting a drag or opening the flowchart. */
const stop = (e: { stopPropagation(): void }) => e.stopPropagation();

/**
 * The SYNC / ASYNC push button of a task card. Pressed = async. A task
 * waiting in the queue is async and locked (it can't be made sync there).
 */
export function ModeToggle({ task, queued }: { task: Task; queued: boolean }) {
  const { priority } = useServices();
  const [error, setError] = useState<string | null>(null);
  const mode = modeOf(task);
  const next = mode === "async" ? "sync" : "async";
  const locked = queued && mode === "async";
  const title = locked
    ? "Async while it waits in the queue"
    : mode === "async"
      ? "Async: switching to it costs focus only once per window. Press to make it sync"
      : "Sync: every switch to it costs focus. Press to make it async";
  return (
    <span className="mode-toggle-wrap">
      <button
        type="button"
        className={`mode-toggle ${mode}`}
        aria-pressed={mode === "async"}
        aria-label={`${task.title}: ${mode}${locked ? " (locked while queued)" : ""}`}
        title={title}
        disabled={locked}
        onPointerDown={stop}
        onKeyDown={stop}
        onDoubleClick={stop}
        onClick={(e) => {
          e.stopPropagation();
          setError(null);
          void priority.setMode(task.id, next).catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
        }}
      >
        {mode}
      </button>
      {error && (
        <span className="error mode-error" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}
