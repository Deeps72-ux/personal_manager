import type { CSSProperties, ReactNode } from "react";
import type { Task } from "@pm/shared";
import { formatDayLong } from "../core/views.ts";
import { hasFlow } from "../core/flow.ts";
import { FolderChip } from "./folder-chip.tsx";
import { useOpenFlow } from "./flow-opener.tsx";
import { FlowIcon } from "./icons.tsx";
import { cardLook } from "./colors.ts";
import { ModeToggle } from "./mode-toggle.tsx";
import { useOptionalReasonPrompt } from "./reason-prompt.tsx";

export { cardLook } from "./colors.ts";

export function TaskCard({
  task,
  index,
  rank,
  onRank,
  rankSet = false,
  actions,
  folder = null,
  style,
  className = "",
  tilt = true,
  openable = false,
  mode,
}: {
  task: Task;
  index?: number;
  /** The badge number (default: index + 1). */
  rank?: number;
  /** Makes the badge a button (edit the rank). */
  onRank?: () => void;
  /** The rank was typed or comes from a folder (not its plain position). */
  rankSet?: boolean;
  actions?: ReactNode;
  /** Name of the task's folder, shown under the title (null = none). */
  folder?: string | null;
  style?: CSSProperties;
  className?: string;
  tilt?: boolean;
  /** Double-click / double-tap opens the task's flowchart. */
  openable?: boolean;
  /** Show the sync / async button (`queued`: it waits in the queue, so it is locked async). */
  mode?: { queued: boolean };
}) {
  const reasons = useOptionalReasonPrompt();
  const look = cardLook(task.id);
  const openFlow = useOpenFlow(task.id, openable);
  const flow = hasFlow(task.flow);
  return (
    <article
      {...openFlow}
      className={`taskcard ${openable ? "openable" : ""} ${className}`}
      style={{ "--hue": look.hue, "--tilt": tilt ? `${look.tilt}deg` : "0deg", ...style } as CSSProperties}
    >
      {index !== undefined &&
        (onRank ? (
          <button
            type="button"
            className={`rank rank-btn ${rankSet ? "rank-set" : ""}`}
            aria-label={`Rank ${rank ?? index + 1} of ${task.title}: change`}
            title="Change rank"
            onPointerDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
            onClick={onRank}
          >
            #{rank ?? index + 1}
          </button>
        ) : (
          <span className={`rank ${rankSet ? "rank-set" : ""}`}>#{rank ?? index + 1}</span>
        ))}
      <div className="taskcard-body">
        <h3>
          {task.title}
          {flow && (
            <span className="flow-mark" title="Has a flowchart (double-click to open)" aria-label="has a flowchart">
              <FlowIcon />
            </span>
          )}
        </h3>
        <FolderChip name={folder} />
        {task.description && <p className="desc">{task.description}</p>}
        {task.dueDate && <span className="due">Due {formatDayLong(task.dueDate)}</span>}
        {(mode || (task.reasonLogId && reasons)) && (
          <div className="taskcard-tags">
            {mode && <ModeToggle task={task} queued={mode.queued} />}
            {task.reasonLogId && reasons && (
              <button
                type="button"
                className="reason-btn"
                onPointerDown={(e) => e.stopPropagation()}
                onKeyDown={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  reasons.askFor(task.reasonLogId!);
                }}
              >
                Give reason
              </button>
            )}
          </div>
        )}
      </div>
      {actions && <div className="taskcard-actions">{actions}</div>}
    </article>
  );
}
