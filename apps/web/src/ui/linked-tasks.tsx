/**
 * Under a LOG entry: the task(s) it was logged for, as live links that open
 * the task's window (also when the task was renamed or deleted since), and
 * the description as it was when logged (a frozen copy). Older logs have no
 * links and show nothing.
 */
import { useContext } from "react";
import type { LogEntry } from "@pm/shared";
import { FlowOpener } from "./flow-opener.tsx";
import { useLive } from "./services.tsx";

const SHORT = 140;

export function LinkedTasks({ entry }: { entry: LogEntry }) {
  const open = useContext(FlowOpener);
  const ids = entry.taskIds ?? [];
  const byId = useLive(async (s) => new Map((await s.store.listAllTasks()).map((t) => [t.id, t])), []);
  const desc = entry.taskDescription?.trim();
  if (ids.length === 0 && !desc) return null;
  return (
    <span className="entry-links">
      {open &&
        byId &&
        ids.map((id) => {
          const t = byId.get(id);
          if (!t) return null; // cleaned up for good
          const renamed = t.title !== entry.taskTitle;
          return (
            <button
              key={id}
              type="button"
              className="ghost small entry-open"
              title={t.deletedAt != null ? "Open the deleted task (it can be restored there)" : "Open the task"}
              onClick={() => open(id)}
            >
              Open task{renamed ? `: ${t.title}` : ""}
              {t.deletedAt != null && <span className="muted"> (deleted)</span>}
            </button>
          );
        })}
      {desc && (
        <span className="entry-meta muted entry-desc" title={desc}>
          description then: {desc.length > SHORT ? `${desc.slice(0, SHORT)}…` : desc}
        </span>
      )}
    </span>
  );
}
