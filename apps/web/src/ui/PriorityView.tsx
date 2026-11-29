import { useEffect, useMemo, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  closestCenter,
  pointerWithin,
  rectIntersection,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { effectiveHistory, inForceAt } from "@pm/shared";
import { slotLabel } from "../core/actions.ts";
import { buildFolderTree } from "../core/folders.ts";
import { canConfirm, scoringOrder, splitPriority, type QueuedTask, type RankedCard } from "../core/views.ts";
import { cardLook } from "./colors.ts";
import { CheckIcon, FolderIcon, GripIcon, QueueIcon, ScheduleIcon, XIcon } from "./icons.tsx";
import { ScheduleDialog } from "./ScheduleView.tsx";
import { formatWait, heat, useNow, type Heat } from "./queue-heat.ts";
import { useLive, useServices } from "./services.tsx";
import { TaskCard } from "./TaskCard.tsx";
import { FolderChip, useFolderName } from "./folder-chip.tsx";
import { useDragAutoScroll } from "./drag-autoscroll.ts";

const QUEUE_ID = "waiting-queue";
const EXIT_ID = "queue-exit";

/** The queue icon wins whenever the pointer / finger is over it; otherwise the nearest card. */
const collision: CollisionDetection = (args) => {
  const onQueue = pointerWithin(args).filter((c) => c.id === QUEUE_ID);
  if (onQueue.length) return onQueue;
  return closestCenter({ ...args, droppableContainers: args.droppableContainers.filter((c) => c.id !== QUEUE_ID) });
};

const heatStyle = (h: Heat) =>
  ({
    "--q-color": h.color,
    "--q-glow": `${h.glow}px`,
    "--q-pulse": h.pulse === null ? "0s" : `${h.pulse}s`,
  }) as CSSProperties;

/**
 * PRIORITY: the list you build from the TASKS tab ("Add to list now" on a
 * task or a folder). A folder is one block with one rank: every task inside
 * it counts as that rank. Drag to reorder, ✕ to take an item off, "Empty
 * list" to start over.
 *
 * Top right: the WAITING QUEUE (drag a task card onto it to park it), the
 * CONFIRM icon (changes only count for scores once you press it), and the
 * SCHEDULE icon: save the list shown for a later time instead of confirming
 * it. Scheduled lists show in the LOG calendar (a day → Priority).
 */
export function PriorityView({ onGoToTasks }: { onGoToTasks: () => void }) {
  const { priority } = useServices();
  const data = useLive(
    async (s) => ({
      ...splitPriority(await s.store.listTasks(), await s.store.listPlacements(), await s.store.listFolders()),
      tasks: await s.store.listTasks(),
      folders: await s.store.listFolders(),
    }),
    [],
  );
  const timeline = useLive(async (s) => ({ history: effectiveHistory(await s.store.listHistory(), await s.store.listSlots()), slots: await s.store.listSlots() }), []);
  const [confirming, setConfirming] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [askEmpty, setAskEmpty] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // Optimistic order while the drop is being written, so cards never jump back.
  const [optimistic, setOptimistic] = useState<string[] | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [queueOpen, setQueueOpen] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const now = useNow(1000);
  const folderName = useFolderName();
  // The order scores use NOW: the last confirmed one, or a scheduled list during its slot.
  const confirmed = timeline === undefined ? undefined : inForceAt(timeline.history, now);
  const runningSlot = timeline?.slots.find((s) => s.startMs <= now && now < s.endMs);
  const taskCount = useMemo(() => {
    if (!data) return (_: string) => 0;
    const tree = buildFolderTree(data.folders, data.tasks);
    return (id: string) => tree.taskCount(id);
  }, [data]);

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    // Press-and-hold on phones, so normal swipes still scroll the list.
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const edgeScroll = useDragAutoScroll();
  if (!data) return null;
  const { queue, ranked } = data;
  const cardOf = new Map(ranked.map((c) => [c.id, c]));
  const ids = (optimistic ?? ranked.map((c) => c.id)).filter((id) => cardOf.has(id));
  const active = activeId ? cardOf.get(activeId) : undefined;
  const pending = confirmed !== undefined && canConfirm(scoringOrder(ranked), confirmed);
  const editingCard = editing ? cardOf.get(editing) : undefined;
  const confirm = () => {
    if (!pending || confirming) return;
    setConfirming(true);
    void priority
      .confirm()
      .catch((err: unknown) => console.error(err))
      .finally(() => setConfirming(false));
  };

  const onDragStart = (e: DragStartEvent) => {
    setActiveId(String(e.active.id));
    setNote(null);
    edgeScroll.start(e.activatorEvent);
  };
  const onDragEnd = (e: DragEndEvent) => {
    edgeScroll.stop();
    setActiveId(null);
    const id = String(e.active.id);
    if (e.over?.id === QUEUE_ID) {
      if (cardOf.get(id)?.kind === "folder") {
        setNote("A folder can't wait in the queue: use ✕ to take it off the list.");
        return;
      }
      setOptimistic(ids.filter((x) => x !== id));
      void priority.enqueue(id).finally(() => setOptimistic(null));
      return;
    }
    const from = ids.indexOf(id);
    const to = e.over ? ids.indexOf(String(e.over.id)) : -1;
    if (from < 0 || to < 0 || from === to) return;
    setOptimistic(arrayMove(ids, from, to));
    void priority.move(id, to).finally(() => setOptimistic(null));
  };
  const remove = (c: RankedCard) => {
    setNote(null);
    setOptimistic(ids.filter((x) => x !== c.id));
    void priority.remove({ kind: c.kind, id: c.id }).finally(() => setOptimistic(null));
  };

  return (
    <section className="view">
      <DndContext
        sensors={sensors}
        collisionDetection={collision}
        autoScroll={false}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onDragCancel={() => {
          edgeScroll.stop();
          setActiveId(null);
        }}
      >
        <div className="view-head priority-head">
          <div className="priority-title">
            <h2 className="section-title">
              Priority <span className="count">{ids.length}</span>
            </h2>
            {ids.length > 0 && (
              <p className="hint">
                Drag to reorder, or a task onto the queue to park it. On a phone, press and hold first. Tap # to type a
                rank; items can share one. A folder counts for every task inside it. Dragging erases typed ranks.
              </p>
            )}
            {runningSlot && (
              <p className="hint slot-hint" role="status">
                Scheduled list in force until {slotLabel(runningSlot).split("–")[1]}. Then the list from before comes back.
              </p>
            )}
            {pending && (
              <p className="hint confirm-hint" role="status">
                {confirmed
                  ? "List changed: scores still use the last confirmed list. Press ✓ to use it now, or schedule it for later."
                  : "Nothing confirmed yet: logs are not scored until you press ✓."}
              </p>
            )}
          </div>
          <button
            type="button"
            className="schedule-btn"
            disabled={ids.length === 0}
            onClick={() => setScheduling(true)}
            aria-label="Schedule this list for a later time"
            title="Schedule this list for a later time"
          >
            <ScheduleIcon />
          </button>
          <button
            type="button"
            className={`confirm-btn ${pending ? "pending" : ""}`}
            disabled={!pending || confirming}
            onClick={confirm}
            aria-label={pending ? "Confirm this priority order" : "Priority order confirmed"}
            title={pending ? "Confirm this priority order" : "This order is confirmed"}
          >
            <CheckIcon />
          </button>
          <QueueButton queue={queue} now={now} dragging={activeId !== null} onOpen={() => setQueueOpen(true)} />
        </div>

        {note && (
          <p className="notice" role="status">
            {note}
          </p>
        )}
        {ids.length > 0 &&
          (askEmpty ? (
            <div className="empty-ask" role="group" aria-label="Empty the list?">
              <span>Empty the list? Scores keep the last confirmed list until you press ✓.</span>
              <span className="inline-confirm">
                <button
                  type="button"
                  className="danger small"
                  onClick={() => {
                    setAskEmpty(false);
                    void priority.empty();
                  }}
                >
                  Empty
                </button>
                <button type="button" className="ghost small" onClick={() => setAskEmpty(false)}>
                  Cancel
                </button>
              </span>
            </div>
          ) : (
            <div className="list-tools">
              <button type="button" className="ghost small" onClick={() => setAskEmpty(true)}>
                Empty list
              </button>
            </div>
          ))}

        {ids.length === 0 ? (
          <div className="empty">
            <p>
              {queue.length ? "Nothing on the list (some tasks are waiting in the queue)." : "Your list is empty."} Add tasks
              or folders from the Tasks tab with “Add to list now”.
            </p>
            <button className="primary" onClick={onGoToTasks}>
              Go to Tasks
            </button>
          </div>
        ) : (
          <SortableContext items={ids} strategy={verticalListSortingStrategy}>
            <ol className="stack">
              {ids.map((id, i) => {
                const c = cardOf.get(id)!;
                return (
                  <SortableCard
                    key={id}
                    card={c}
                    index={i}
                    exact={!optimistic}
                    folder={c.task ? folderName(c.task) : null}
                    count={c.kind === "folder" ? taskCount(c.id) : 0}
                    onRank={() => setEditing(id)}
                    onRemove={() => remove(c)}
                  />
                );
              })}
            </ol>
          </SortableContext>
        )}
        <DragOverlay dropAnimation={{ duration: 180, easing: "cubic-bezier(.2,.8,.2,1)" }}>
          {active ? (
            active.task ? (
              <TaskCard task={active.task} className="dragging" actions={<GripIcon />} folder={folderName(active.task)} />
            ) : (
              <FolderCard card={active} count={taskCount(active.id)} className="dragging" actions={<GripIcon />} />
            )
          ) : null}
        </DragOverlay>
      </DndContext>

      {scheduling && <ScheduleDialog start={{ kind: "shown" }} onClose={() => setScheduling(false)} />}
      {queueOpen && <QueueModal queue={queue} now={now} onClose={() => setQueueOpen(false)} />}
      {editingCard && <RankDialog card={editingCard} max={ranked.length} onClose={() => setEditing(null)} />}
    </section>
  );
}

/** A FOLDER block on the list: its name, how many tasks it holds, its rank. */
function FolderCard({
  card,
  count,
  index,
  rank,
  rankSet = false,
  onRank,
  actions,
  className = "",
}: {
  card: RankedCard;
  count: number;
  index?: number;
  rank?: number;
  rankSet?: boolean;
  onRank?: () => void;
  actions?: ReactNode;
  className?: string;
}) {
  const look = cardLook(card.id);
  return (
    <article className={`taskcard foldercard ${className}`} style={{ "--hue": look.hue, "--tilt": `${look.tilt}deg` } as CSSProperties}>
      {index !== undefined && onRank && (
        <button
          type="button"
          className={`rank rank-btn ${rankSet ? "rank-set" : ""}`}
          aria-label={`Rank ${rank ?? index + 1} of ${card.title}: change`}
          title="Change rank"
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          onClick={onRank}
        >
          #{rank ?? index + 1}
        </button>
      )}
      <div className="taskcard-body">
        <h3>
          <span className="foldercard-icon" aria-hidden="true">
            <FolderIcon />
          </span>
          {card.title}
        </h3>
        <span className="muted foldercard-count">
          Folder · {count} task{count === 1 ? "" : "s"} inside count as this rank
        </span>
      </div>
      {actions && <div className="taskcard-actions">{actions}</div>}
    </article>
  );
}

function SortableCard({
  card,
  index,
  exact,
  folder,
  count,
  onRank,
  onRemove,
}: {
  card: RankedCard;
  index: number;
  /** False while a drop is being written: show positions. */
  exact: boolean;
  folder: string | null;
  count: number;
  onRank: () => void;
  onRemove: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: card.id });
  const rank = exact ? card.rank : index + 1;
  const actions = (
    <>
      <button
        type="button"
        className="icon"
        aria-label={`Remove ${card.title} from the list`}
        title="Take off the list"
        onPointerDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        onClick={onRemove}
      >
        <XIcon />
      </button>
      <GripIcon />
    </>
  );
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`stack-item ${isDragging ? "placeholder" : ""}`}
      {...attributes}
      {...listeners}
      aria-label={`${rank}. ${card.kind === "folder" ? "Folder " : ""}${card.title}`}
    >
      {card.task ? (
        <TaskCard
          task={card.task}
          index={index}
          rank={rank}
          rankSet={exact && card.source === "card"}
          onRank={onRank}
          actions={actions}
          folder={folder}
          openable
        />
      ) : (
        <FolderCard card={card} count={count} index={index} rank={rank} rankSet={exact && card.source === "card"} onRank={onRank} actions={actions} />
      )}
    </li>
  );
}

/** Type an item's rank (1 up to the number of items; ties allowed) or clear it (back to its position). */
function RankDialog({ card, max, onClose }: { card: RankedCard; max: number; onClose: () => void }) {
  const { priority } = useServices();
  const [value, setValue] = useState(card.source === "card" ? String(card.rank) : "");
  const [error, setError] = useState<string | null>(null);
  const run = async (rank: number | null) => {
    setError(null);
    try {
      await priority.setRank(card.id, rank);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(value.trim() === "" ? null : Number(value));
  };
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal rank-modal" role="dialog" aria-modal="true" aria-label={`Rank of ${card.title}`}>
        <div className="modal-head">
          <h2>Rank of “{card.title}”</h2>
          <button className="icon" aria-label="Close" onClick={onClose}>
            <XIcon />
          </button>
        </div>
        <p className="hint">
          Its position is #{card.position}. Items can share a rank: doing any of the #1 items counts as no deviation.
        </p>
        <form className="rank-form" onSubmit={submit} noValidate>
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={max}
            step={1}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={String(card.position)}
            aria-label="Rank"
            autoFocus
          />
          <button className="primary small">Save</button>
          {card.source === "card" && (
            <button type="button" className="ghost small" onClick={() => void run(null)}>
              Clear
            </button>
          )}
        </form>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

/** The icon: a drop target while dragging, opens the queue when tapped. Glows by the OLDEST task's wait. */
function QueueButton({
  queue,
  now,
  dragging,
  onOpen,
}: {
  queue: readonly QueuedTask[];
  now: number;
  dragging: boolean;
  onOpen: () => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: QUEUE_ID });
  const oldest = queue[0];
  const h = oldest ? heat(now - oldest.queuedAt) : null;
  const label = oldest
    ? `Waiting queue: ${queue.length} task${queue.length === 1 ? "" : "s"}, oldest waiting ${formatWait(now - oldest.queuedAt)}`
    : "Waiting queue: empty";
  return (
    <button
      ref={setNodeRef}
      type="button"
      className={`queue-btn ${h ? "hot" : ""} ${h?.pulse ? "pulsing" : ""} ${dragging ? "armed" : ""} ${isOver ? "over" : ""}`}
      style={h ? heatStyle(h) : undefined}
      onClick={onOpen}
      aria-label={label}
      title={label}
    >
      <QueueIcon />
      {queue.length > 0 && <span className="queue-count">{queue.length}</span>}
    </button>
  );
}

/**
 * The WAITING QUEUE as a downward pipeline: newest on top, the first one in
 * at the bottom. Only the bottom task can be pulled out (dragged down into
 * the outlet): it goes back to the priority list at the top (#1).
 */
function QueueModal({ queue, now, onClose }: { queue: readonly QueuedTask[]; now: number; onClose: () => void }) {
  const { priority } = useServices();
  const [leaving, setLeaving] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 8 } }),
    useSensor(KeyboardSensor),
  );

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => e.key === "Escape" && !dragging && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, dragging]);

  const shown = queue.filter((q) => q.task.id !== leaving);
  const bottom = shown[0];
  const pipeline = [...shown].reverse(); // newest first, oldest last (bottom)

  const edgeScroll = useDragAutoScroll();
  const onDragEnd = (e: DragEndEvent) => {
    edgeScroll.stop();
    setDragging(false);
    if (e.over?.id !== EXIT_ID || !bottom) return;
    const id = bottom.task.id;
    setLeaving(id);
    void priority.dequeue(id).finally(() => setLeaving(null));
  };

  return (
    <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal queue-modal" role="dialog" aria-modal="true" aria-label="Waiting queue">
        <div className="modal-head">
          <h2>
            Waiting queue <span className="count">{shown.length}</span>
          </h2>
          <button className="icon" aria-label="Close" onClick={onClose}>
            <XIcon />
          </button>
        </div>
        {shown.length === 0 ? (
          <p className="empty">Nothing is waiting. Drag a priority card onto the queue icon to park it here.</p>
        ) : (
          <DndContext
            sensors={sensors}
            collisionDetection={(a) => {
              const hit = pointerWithin(a);
              return hit.length ? hit : rectIntersection(a); // keyboard drags have no pointer
            }}
            autoScroll={false}
            onDragStart={(e: DragStartEvent) => {
              setDragging(true);
              edgeScroll.start(e.activatorEvent);
            }}
            onDragEnd={onDragEnd}
            onDragCancel={() => {
              edgeScroll.stop();
              setDragging(false);
            }}
          >
            <p className="hint">
              In at the top, out at the bottom. Pull the bottom task down and out: it goes back to the top of your
              priority list as #1. Confirm the order there to score it.
            </p>
            <ol className="pipeline">
              {pipeline.map((q) =>
                q === bottom ? (
                  <BottomCard key={q.task.id} item={q} now={now} />
                ) : (
                  <li key={q.task.id} className="pipe-item" style={heatStyle(heat(now - q.queuedAt))}>
                    <QueueCard item={q} now={now} />
                  </li>
                ),
              )}
            </ol>
            <Outlet armed={dragging} />
          </DndContext>
        )}
      </div>
    </div>
  );
}

function QueueCard({ item, now }: { item: QueuedTask; now: number }) {
  const h = heat(now - item.queuedAt);
  const folderName = useFolderName();
  return (
    <div className={`queue-card ${h.pulse ? "pulsing" : ""}`}>
      <span className="queue-card-main">
        <span className="queue-card-title">{item.task.title}</span>
        <FolderChip name={folderName(item.task)} />
      </span>
      <span className="queue-card-wait">waiting {formatWait(now - item.queuedAt)}</span>
    </div>
  );
}

function BottomCard({ item, now }: { item: QueuedTask; now: number }) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({ id: `pop-${item.task.id}` });
  return (
    <li
      ref={setNodeRef}
      className={`pipe-item bottom ${isDragging ? "lifting" : ""}`}
      style={{ ...heatStyle(heat(now - item.queuedAt)), transform: CSS.Translate.toString(transform) }}
      aria-label={`${item.task.title}, first in line. Drag down and out to put it back at the top of the priority list as #1.`}
      {...attributes}
      {...listeners}
    >
      <QueueCard item={item} now={now} />
    </li>
  );
}

function Outlet({ armed }: { armed: boolean }) {
  const { setNodeRef, isOver } = useDroppable({ id: EXIT_ID });
  return (
    <div ref={setNodeRef} className={`queue-outlet ${armed ? "armed" : ""} ${isOver ? "over" : ""}`}>
      {isOver ? "Release: back to the list as #1" : "↓ Pull out here (back to the list as #1)"}
    </div>
  );
}
