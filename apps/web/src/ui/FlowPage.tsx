/**
 * A task's FLOWCHART page, opened by double-clicking (double-tapping) a task
 * card in TASKS or PRIORITY. Three views:
 *   - Steps:  the step list (steps, yes/no decisions, loops, sub-steps,
 *             notes, links to other tasks); undo/redo; copy from a task;
 *   - Chart:  the same steps drawn automatically; boxes can be dragged,
 *             Tidy puts them back; a step's sub-steps open as their own chart;
 *   - Follow: one step at a time, big, remembering where you stopped;
 *   - Notes:  the task's description and its DIARY (dated entries).
 * A DELETED task (opened from a log) shows a Restore button on top.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { Flow, FlowFollow, FlowKind, FlowNode, Task } from "@pm/shared";
import {
  EMPTY_FLOW,
  START,
  atStart,
  changeKind,
  copyFlow,
  countNodes,
  findNode,
  followAgain,
  followAnswer,
  followDone,
  followNext,
  followView,
  hasFlow,
  insertAfter,
  insertNode,
  listAt,
  loopLabel,
  newNode,
  nodeLabel,
  removeNode,
  roundsLeft,
  shiftNode,
  tidy,
  updateNode,
  validFollow,
  type ListRef,
} from "../core/flow.ts";
import { anchor, layoutFlow, type Box, type Layout } from "../core/flow-layout.ts";
import { ArrowDownIcon, ArrowUpIcon, ChevronLeft, FlowIcon, MoreIcon, RedoIcon, UndoIcon, XIcon } from "./icons.tsx";
import { NotesView } from "./NotesView.tsx";
import { useLive, useServices } from "./services.tsx";

type View = "steps" | "chart" | "follow" | "notes";
const SAVE_MS = 500;
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Ways out: the Back button (top left), the browser's or phone's Back
 * button, and Esc. A linked task's flowchart opened from a step is one
 * level deeper: Back first returns to the flowchart it came from.
 */
export function FlowPage({ taskId, from, onClose }: { taskId: string; from: string; onClose: () => void }) {
  // Deleted tasks too: a log can open the task it was made for.
  const tasks = useLive((s) => s.store.listAllTasks(), []);
  // Linked steps open other tasks' flowcharts on top: Back returns.
  const [stack, setStack] = useState<string[]>([taskId]);
  const current = stack.at(-1)!;
  const task = tasks?.find((t) => t.id === current);
  const prev = stack.length > 1 ? tasks?.find((t) => t.id === stack.at(-2)) : undefined;

  // Each level is a browser history entry, so the system Back button steps out.
  const depth = useRef(0);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    window.history.pushState({ pmFlow: 1 }, "");
    depth.current = 1;
    const onPop = () => {
      depth.current = Math.max(0, depth.current - 1);
      setStack((s) => {
        if (s.length > 1) return s.slice(0, -1);
        closeRef.current();
        return s;
      });
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const back = () => {
    if (depth.current > 0) window.history.back(); // popstate does the rest
    else if (stack.length > 1) setStack(stack.slice(0, -1));
    else onClose();
  };
  const closeAll = () => {
    if (depth.current > 0) {
      const n = depth.current;
      depth.current = 0;
      window.history.go(-n);
    }
    onClose();
  };
  const openTask = (id: string) => {
    window.history.pushState({ pmFlow: 1 }, "");
    depth.current++;
    setStack([...stack, id]);
  };
  const closeAllRef = useRef(closeAll);
  closeAllRef.current = closeAll;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector(".flow-page .modal-backdrop")) closeAllRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    // The page behind does not scroll under the flowchart.
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, []);

  if (!tasks) return <div className="flow-page" aria-busy="true" />;
  const backTo = prev ? prev.title : from;
  return (
    <div className="flow-page" role="dialog" aria-modal="true" aria-label={task ? `Flowchart: ${task.title}` : "Flowchart"}>
      <header className="flow-head">
        <button className="ghost flow-back" onClick={back} aria-label={`Back to ${backTo}`} title="Back (Esc)">
          <ChevronLeft /> <span>{backTo}</span>
        </button>
        <h2 className="flow-title">
          <FlowIcon /> <span>{task?.title ?? "Flowchart"}</span>
        </h2>
        {prev && (
          <button className="icon" aria-label={`Close, back to ${from}`} title={`Back to ${from}`} onClick={closeAll}>
            <XIcon />
          </button>
        )}
      </header>
      {task?.deletedAt != null && <DeletedBanner task={task} />}
      {task ? (
        <FlowEditor key={task.id} task={task} tasks={tasks} onOpenTask={openTask} />
      ) : (
        <p className="empty">That task was deleted for good.</p>
      )}
    </div>
  );
}

/** A deleted task: say so, and offer to bring it back. */
function DeletedBanner({ task }: { task: Task }) {
  const { tasks } = useServices();
  const [busy, setBusy] = useState(false);
  const when = new Date(task.deletedAt!).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  return (
    <div className="deleted-banner" role="status">
      <span>This task was deleted ({when}).</span>
      <button
        className="primary small"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void tasks.restore(task.id).finally(() => setBusy(false));
        }}
      >
        Restore
      </button>
    </div>
  );
}

function FlowEditor({ task, tasks, onOpenTask }: { task: Task; tasks: Task[]; onOpenTask: (id: string) => void }) {
  const { flows } = useServices();
  const [view, setView] = useState<View>(hasFlow(task.flow) ? "follow" : "steps");
  const [draft, setDraft] = useState<Flow>(task.flow ?? EMPTY_FLOW);
  const [past, setPast] = useState<Flow[]>([]);
  const [future, setFuture] = useState<Flow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [copying, setCopying] = useState(false);
  const [focusId, setFocusId] = useState<string | null>(null);
  const lastKey = useRef<{ key: string; at: number } | null>(null);
  const pending = useRef<{ flow: Flow; timer: ReturnType<typeof setTimeout> } | null>(null);

  const flush = useCallback(() => {
    const p = pending.current;
    if (!p) return;
    clearTimeout(p.timer);
    pending.current = null;
    flows.save(task.id, p.flow).catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  }, [flows, task.id]);
  useEffect(() => flush, [flush]); // leaving the page saves what is left

  // Saved on another device (and nothing waiting to be saved here): show it.
  useEffect(() => {
    if (!pending.current && !same(task.flow ?? EMPTY_FLOW, draft)) setDraft(task.flow ?? EMPTY_FLOW);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.flow]);

  /** Every edit: shown at once, saved shortly after; typing in one field is one undo step. */
  const change = (next: Flow, key?: string) => {
    const now = Date.now();
    const merge = key && lastKey.current?.key === key && now - lastKey.current.at < 1500;
    if (!merge) {
      setPast([...past.slice(-99), draft]);
      setFuture([]);
    }
    lastKey.current = key ? { key, at: now } : null;
    setDraft(next);
    setError(null);
    if (pending.current) clearTimeout(pending.current.timer);
    pending.current = { flow: next, timer: setTimeout(flush, SAVE_MS) };
  };
  const jump = (to: Flow, from: "past" | "future") => {
    if (from === "past") {
      setPast(past.slice(0, -1));
      setFuture([draft, ...future]);
    } else {
      setFuture(future.slice(1));
      setPast([...past, draft]);
    }
    lastKey.current = null;
    setDraft(to);
    if (pending.current) clearTimeout(pending.current.timer);
    pending.current = { flow: to, timer: setTimeout(flush, SAVE_MS) };
  };
  const undo = () => past.length && jump(past.at(-1)!, "past");
  const redo = () => future.length && jump(future[0]!, "future");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z" || view === "follow" || view === "notes") return;
      if (e.target instanceof HTMLElement && e.target.closest("input, textarea, select")) return; // the field's own undo
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const add = (ref: ListRef, kind: FlowKind) => {
    const n = newNode(kind);
    change(insertNode(draft, ref, n));
    setFocusId(n.id);
  };
  // Steps can link to live tasks only (deleted ones are here just so links to them still show their title).
  const others = useMemo(
    () => tasks.filter((t) => t.id !== task.id && t.deletedAt == null).sort((a, b) => a.title.localeCompare(b.title)),
    [tasks, task.id],
  );
  const titleOf = (id: string) => tasks.find((t) => t.id === id)?.title ?? null;
  const editTools = (
    <div className="flow-tools">
      <button className="icon" aria-label="Undo" title="Undo" disabled={!past.length} onClick={undo}>
        <UndoIcon />
      </button>
      <button className="icon" aria-label="Redo" title="Redo" disabled={!future.length} onClick={redo}>
        <RedoIcon />
      </button>
      {view === "chart" ? (
        <button className="ghost small" onClick={() => change(tidy(draft))} title="Put every box back in its place">
          Tidy
        </button>
      ) : (
        <button className="ghost small" onClick={() => setCopying(true)} disabled={!others.some((t) => hasFlow(t.flow))}>
          Copy from…
        </button>
      )}
    </div>
  );

  return (
    <>
      <div className="flow-bar">
        <div className="segmented four flow-views" role="tablist" aria-label="Flowchart view">
          {(["steps", "chart", "follow", "notes"] as const).map((v) => (
            <button key={v} role="tab" aria-selected={view === v} onClick={() => (flush(), setView(v))}>
              {v === "steps" ? "Steps" : v === "chart" ? "Chart" : v === "follow" ? "Follow" : "Notes"}
            </button>
          ))}
        </div>
        {view !== "follow" && view !== "notes" && editTools}
      </div>
      {error && (
        <p className="error flow-error" role="alert">
          {error}
        </p>
      )}
      <div className="flow-body">
        {view === "steps" && (
          <div className="flow-steps">
            {draft.nodes.length === 0 && (
              <p className="hint">
                Write down how to do this task: steps in order, yes/no questions with what to do for each answer, and loops for
                what repeats. Then use Follow to go through it one step at a time.
              </p>
            )}
            <StepList
              nodes={draft.nodes}
              listRef={{ node: null, branch: "root" }}
              flow={draft}
              change={change}
              add={add}
              focusId={focusId}
              others={others}
              titleOf={titleOf}
            />
          </div>
        )}
        {view === "chart" && (
          <ChartView flow={draft} change={change} titleOf={titleOf} onOpenTask={(id) => (flush(), onOpenTask(id))} />
        )}
        {view === "follow" && (
          <FollowView task={task} flow={draft} titleOf={titleOf} onOpenTask={(id) => (flush(), onOpenTask(id))} onEdit={() => setView("steps")} />
        )}
        {view === "notes" && <NotesView task={task} />}
      </div>
      {copying && (
        <CopyDialog
          tasks={others.filter((t) => hasFlow(t.flow))}
          replacing={draft.nodes.length > 0}
          onPick={(t) => {
            change(copyFlow(t.flow!));
            setCopying(false);
          }}
          onClose={() => setCopying(false)}
        />
      )}
    </>
  );
}

// ───────────── Steps ─────────────

const KIND_LABEL: Record<FlowKind, string> = { step: "Step", decision: "Decision", loop: "Loop" };
const PLACEHOLDER: Record<FlowKind, string> = {
  step: "What to do",
  decision: "Question (yes / no)?",
  loop: "Until… (or what repeats)",
};

interface ListProps {
  nodes: readonly FlowNode[];
  listRef: ListRef;
  flow: Flow;
  change: (next: Flow, key?: string) => void;
  add: (ref: ListRef, kind: FlowKind) => void;
  focusId: string | null;
  others: Task[];
  titleOf: (id: string) => string | null;
}

function StepList(props: ListProps) {
  const { nodes, listRef, add } = props;
  return (
    <div className="flow-list">
      {nodes.length > 0 && (
        <ol className="flow-rows">
          {nodes.map((n, i) => (
            <StepRow key={n.id} {...props} node={n} index={i} count={nodes.length} />
          ))}
        </ol>
      )}
      <div className="flow-add" role="group" aria-label="Add">
        {(["step", "decision", "loop"] as const).map((k) => (
          <button key={k} className="ghost small" onClick={() => add(listRef, k)}>
            + {KIND_LABEL[k]}
          </button>
        ))}
      </div>
    </div>
  );
}

function StepRow({ node: n, index, count, ...props }: ListProps & { node: FlowNode; index: number; count: number }) {
  const { flow, change, focusId, others, titleOf } = props;
  const [more, setMore] = useState(false);
  const set = (patch: Partial<FlowNode>, key?: string) => change(updateNode(flow, n.id, patch), key);
  const linked = n.linkTaskId ? titleOf(n.linkTaskId) : null;
  const sub = (branch: "sub" | "yes" | "no" | "body", label: string) => (
    <div className={`flow-branch branch-${branch}`}>
      <div className="flow-branch-label">{label}</div>
      <StepList {...props} nodes={n[branch] ?? []} listRef={{ node: n.id, branch }} />
    </div>
  );
  return (
    <li className={`flow-row kind-${n.kind}`} data-step={n.id}>
      <div className="flow-row-main">
        <span className="flow-num">{index + 1}</span>
        <select
          className="flow-kind"
          aria-label={`Step ${index + 1} is a`}
          value={n.kind}
          onChange={(e) => change(changeKind(flow, n.id, e.target.value as FlowKind))}
        >
          {(["step", "decision", "loop"] as const).map((k) => (
            <option key={k} value={k}>
              {KIND_LABEL[k]}
            </option>
          ))}
        </select>
        <input
          className="flow-text"
          aria-label={`${KIND_LABEL[n.kind]} ${index + 1}`}
          placeholder={PLACEHOLDER[n.kind]}
          value={n.text}
          maxLength={200}
          autoFocus={focusId === n.id}
          onChange={(e) => set({ text: e.target.value }, `text:${n.id}`)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              const next = newNode("step");
              change(insertAfter(flow, n.id, next));
              requestAnimationFrame(() => document.querySelector<HTMLInputElement>(`[data-step="${next.id}"] .flow-text`)?.focus());
            }
          }}
        />
        <button className="icon" aria-label={`More for step ${index + 1}`} aria-expanded={more} onClick={() => setMore(!more)}>
          <MoreIcon />
        </button>
      </div>
      {n.kind === "loop" && (
        <div className="flow-loop-mode">
          <select
            aria-label="Repeat how"
            value={n.times ? "times" : "until"}
            onChange={(e) => set({ times: e.target.value === "times" ? (n.times ?? 3) : null })}
          >
            <option value="until">Repeat until the text above is true</option>
            <option value="times">Repeat a number of times</option>
          </select>
          {n.times ? (
            <label className="flow-times">
              <TimesInput value={n.times} onChange={(v) => set({ times: v }, `times:${n.id}`)} />
              times
            </label>
          ) : null}
        </div>
      )}
      {more && (
        <div className="flow-more" role="group" aria-label="Step options">
          <button className="icon" aria-label="Move up" disabled={index === 0} onClick={() => change(shiftNode(flow, n.id, -1))}>
            <ArrowUpIcon />
          </button>
          <button className="icon" aria-label="Move down" disabled={index === count - 1} onClick={() => change(shiftNode(flow, n.id, 1))}>
            <ArrowDownIcon />
          </button>
          {n.note === undefined || n.note === null ? (
            <button className="ghost small" onClick={() => set({ note: "" })}>
              Add note
            </button>
          ) : null}
          {n.kind === "step" && !n.sub && (
            <button className="ghost small" onClick={() => set({ sub: [] })}>
              Add sub-steps
            </button>
          )}
          {n.kind === "step" && (
            <select
              aria-label="Link to a task"
              value={n.linkTaskId ?? ""}
              onChange={(e) => set({ linkTaskId: e.target.value || null })}
            >
              <option value="">Link to a task…</option>
              {others.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </select>
          )}
          <button className="ghost small danger-text" onClick={() => change(removeNode(flow, n.id))}>
            Delete{countNodes([n]) > 1 ? ` (with ${countNodes([n]) - 1} inside)` : ""}
          </button>
        </div>
      )}
      {n.note !== undefined && n.note !== null && (
        <div className="flow-note-edit">
          <textarea
            aria-label="Note"
            placeholder="Note: details, why, how…"
            value={n.note}
            maxLength={2000}
            rows={2}
            onChange={(e) => set({ note: e.target.value }, `note:${n.id}`)}
          />
          <button className="icon" aria-label="Remove note" onClick={() => set({ note: null })}>
            <XIcon />
          </button>
        </div>
      )}
      {n.kind === "step" && n.linkTaskId && (
        <p className="flow-link">
          Linked task: <strong>{linked ?? "(deleted task)"}</strong>
          <button className="ghost small" onClick={() => set({ linkTaskId: null })}>
            Unlink
          </button>
        </p>
      )}
      {n.kind === "step" && n.sub && (
        <>
          {sub("sub", "Sub-steps")}
          {n.sub.length === 0 && (
            <button className="ghost small flow-drop-sub" onClick={() => set({ sub: null })}>
              No sub-steps
            </button>
          )}
        </>
      )}
      {n.kind === "decision" && (
        <div className="flow-branches">
          {sub("yes", "If yes")}
          {sub("no", "If no")}
        </div>
      )}
      {n.kind === "loop" && sub("body", "Repeat these")}
    </li>
  );
}

/** A loop's count: the field may be empty while typing; only 1–999 is saved. */
function TimesInput({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => {
    if (Number(text) !== value) setText(String(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <input
      type="number"
      min={1}
      max={999}
      inputMode="numeric"
      aria-label="Times"
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const v = Number(e.target.value);
        if (Number.isInteger(v) && v >= 1 && v <= 999) onChange(v);
      }}
      onBlur={() => setText(String(value))}
    />
  );
}

function CopyDialog({ tasks, replacing, onPick, onClose }: { tasks: Task[]; replacing: boolean; onPick: (t: Task) => void; onClose: () => void }) {
  return (
    <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Copy a flowchart">
        <div className="modal-head">
          <h2>Copy a flowchart from</h2>
          <button className="icon" aria-label="Close" onClick={onClose}>
            <XIcon />
          </button>
        </div>
        {replacing && <p className="hint">It replaces the steps here (Undo brings them back).</p>}
        <ul className="move-list">
          {tasks.map((t) => (
            <li key={t.id}>
              <button className="move-target" onClick={() => onPick(t)}>
                <FlowIcon /> {t.title} <span className="muted">· {countNodes(t.flow!.nodes)} steps</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

// ───────────── Chart ─────────────

function ChartView({
  flow,
  change,
  titleOf,
  onOpenTask,
}: {
  flow: Flow;
  change: (next: Flow, key?: string) => void;
  titleOf: (id: string) => string | null;
  onOpenTask: (id: string) => void;
}) {
  // Sub-steps open as their own chart: the steps whose sub-steps are shown.
  const [path, setPath] = useState<string[]>([]);
  const [zoom, setZoom] = useState(1);
  const live = path.filter((id) => findNode(flow.nodes, id)?.sub);
  const at = live.at(-1);
  const nodes = at ? (listAt(flow, { node: at, branch: "sub" }) ?? []) : flow.nodes;
  const layout = useMemo(() => layoutFlow(nodes), [nodes]);

  return (
    <div className="flow-chart-wrap">
      <div className="flow-chart-bar">
        <nav className="flow-crumbs" aria-label="Chart path">
          <button className="crumb" onClick={() => setPath([])} aria-current={!at}>
            Whole task
          </button>
          {live.map((id, i) => (
            <span key={id}>
              {" › "}
              <button className="crumb" onClick={() => setPath(live.slice(0, i + 1))} aria-current={i === live.length - 1}>
                {nodeLabel(findNode(flow.nodes, id)!)}
              </button>
            </span>
          ))}
        </nav>
        <div className="flow-zoom">
          <button className="icon" aria-label="Zoom out" onClick={() => setZoom(Math.max(0.4, +(zoom - 0.2).toFixed(1)))}>
            −
          </button>
          <button className="icon" aria-label="Zoom in" onClick={() => setZoom(Math.min(2, +(zoom + 0.2).toFixed(1)))}>
            +
          </button>
        </div>
      </div>
      {nodes.length === 0 ? (
        <p className="empty">{at ? "No sub-steps yet: add them in Steps." : "No steps yet: add them in Steps."}</p>
      ) : (
        <Chart
          layout={layout}
          zoom={zoom}
          titleOf={titleOf}
          onMove={(id, dx, dy) => change(updateNode(flow, id, { dx: Math.round(dx), dy: Math.round(dy) }))}
          onOpenSub={(id) => setPath([...live, id])}
          onOpenTask={onOpenTask}
        />
      )}
      <p className="hint">
        Drag a box to move it; Tidy puts every box back. Tap a step with sub-steps to open them; double-tap a linked step to open that
        task's flowchart.
      </p>
    </div>
  );
}

const extrasLine = (n: FlowNode, titleOf: (id: string) => string | null) => {
  const bits: string[] = [];
  if (n.sub?.length) bits.push(`▸ ${n.sub.length} sub-step${n.sub.length === 1 ? "" : "s"}`);
  if (n.linkTaskId) bits.push(`↗ ${titleOf(n.linkTaskId) ?? "deleted task"}`);
  if (n.note?.trim()) bits.push("✎ note");
  return bits.join(" · ");
};

function Chart({
  layout,
  zoom,
  titleOf,
  onMove,
  onOpenSub,
  onOpenTask,
  current,
}: {
  layout: Layout;
  zoom: number;
  titleOf: (id: string) => string | null;
  onMove?: (id: string, dx: number, dy: number) => void;
  onOpenSub?: (id: string) => void;
  onOpenTask?: (id: string) => void;
  /** Follow's step, highlighted. */
  current?: string;
}) {
  const [drag, setDrag] = useState<{ id: string; x: number; y: number; dx: number; dy: number; moved: boolean; pointer: number } | null>(null);
  const lastTap = useRef<{ id: string; at: number } | null>(null);
  const tapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (tapTimer.current && clearTimeout(tapTimer.current)), []);

  // Boxes where they are drawn now (the one being dragged follows the finger).
  const boxes = new Map<string, Box>();
  for (const b of layout.boxes) {
    boxes.set(b.id, drag?.id === b.id && drag.moved ? { ...b, x: b.x + drag.dx, y: b.y + drag.dy } : b);
  }

  const tap = (n: FlowNode) => {
    const now = Date.now();
    const double = lastTap.current?.id === n.id && now - lastTap.current.at < 350;
    lastTap.current = double ? null : { id: n.id, at: now };
    if (tapTimer.current) clearTimeout(tapTimer.current);
    if (double && n.linkTaskId && titleOf(n.linkTaskId)) return onOpenTask?.(n.linkTaskId);
    if (n.sub?.length && onOpenSub) {
      // A linked step waits a moment: a second tap opens the linked task instead.
      if (n.linkTaskId) tapTimer.current = setTimeout(() => onOpenSub(n.id), 360);
      else onOpenSub(n.id);
    }
  };

  const down = (e: ReactPointerEvent, b: Box) => {
    if (!b.node) return;
    if (onMove) (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    setDrag({ id: b.id, x: e.clientX, y: e.clientY, dx: 0, dy: 0, moved: false, pointer: e.pointerId });
  };
  const move = (e: ReactPointerEvent) => {
    if (!drag || drag.pointer !== e.pointerId || !onMove) return;
    const dx = (e.clientX - drag.x) / zoom;
    const dy = (e.clientY - drag.y) / zoom;
    if (drag.moved || Math.hypot(dx, dy) > 5) setDrag({ ...drag, dx, dy, moved: true });
  };
  const up = (e: ReactPointerEvent, b: Box) => {
    const d = drag;
    setDrag(null);
    if (!d || d.pointer !== e.pointerId || !b.node) return;
    if (d.moved && onMove) onMove(b.id, (b.node.dx ?? 0) + d.dx, (b.node.dy ?? 0) + d.dy);
    else tap(b.node);
  };

  let width = layout.width;
  let height = layout.height;
  for (const b of boxes.values()) {
    width = Math.max(width, b.x + b.w + 24);
    height = Math.max(height, b.y + b.h + 24);
  }
  // Arrow labels ("No", "done") sit just outside the arrows: leave room for them.
  const via = layout.edges.flatMap((e) => e.via);
  for (const p of via) width = Math.max(width, p.x + 44);
  const minX = Math.min(0, ...[...boxes.values()].map((b) => b.x - 24), ...via.map((p) => p.x - 44));
  const minY = Math.min(0, ...[...boxes.values()].map((b) => b.y - 24));

  return (
    <div className="flow-chart">
      <svg
        width={(width - minX) * zoom}
        height={(height - minY) * zoom}
        viewBox={`${minX} ${minY} ${width - minX} ${height - minY}`}
        role="img"
        aria-label="Flowchart"
      >
        <defs>
          <marker id="flow-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0 0 10 5 0 10z" className="flow-arrowhead" />
          </marker>
        </defs>
        {layout.edges.map((e, i) => {
          const from = boxes.get(e.from.box);
          const to = boxes.get(e.to.box);
          if (!from || !to) return null;
          const pts = [anchor(from, e.from.side), ...e.via, anchor(to, e.to.side)];
          const lp = pts[1] ?? pts[0]!;
          const isJoin = to.shape === "join";
          return (
            <g key={i} className="flow-edge">
              <polyline points={pts.map((p) => `${p.x},${p.y}`).join(" ")} markerEnd={isJoin ? undefined : "url(#flow-arrow)"} />
              {e.label && (
                <text x={lp.x + (e.from.side === "left" ? -6 : 6)} y={lp.y - 6} textAnchor={e.from.side === "left" ? "end" : "start"} className="flow-edge-label">
                  {e.label}
                </text>
              )}
            </g>
          );
        })}
        {[...boxes.values()].map((b) => {
          if (b.shape === "join") return <circle key={b.id} cx={b.x} cy={b.y} r={3} className="flow-join" />;
          const n = b.node;
          const extras = n ? extrasLine(n, titleOf) : "";
          const lines = extras ? [...b.lines, extras] : b.lines;
          const cx = b.x + b.w / 2;
          const top = b.y + b.h / 2 - ((lines.length - 1) * 18) / 2;
          const clickable = !!n && (!!onMove || !!n.sub?.length || !!n.linkTaskId);
          return (
            <g
              key={b.id}
              className={`flow-box shape-${b.shape} ${current === b.id ? "current" : ""} ${clickable ? "clickable" : ""} ${drag?.id === b.id && drag.moved ? "dragging" : ""}`}
              onPointerDown={n ? (e) => down(e, b) : undefined}
              onPointerMove={n ? move : undefined}
              onPointerUp={n ? (e) => up(e, b) : undefined}
              onPointerCancel={() => setDrag(null)}
            >
              {b.shape === "decision" ? (
                <polygon points={`${b.x},${b.y + b.h / 2} ${cx},${b.y} ${b.x + b.w},${b.y + b.h / 2} ${cx},${b.y + b.h}`} />
              ) : (
                <rect x={b.x} y={b.y} width={b.w} height={b.h} rx={b.shape === "pill" ? b.h / 2 : b.shape === "loop" ? 14 : 8} />
              )}
              <text x={cx} y={top} textAnchor="middle" dominantBaseline="middle">
                {lines.map((l, i) => (
                  <tspan key={i} x={cx} dy={i === 0 ? 0 : 18} className={extras && i === lines.length - 1 ? "flow-extras" : undefined}>
                    {l}
                  </tspan>
                ))}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

// ───────────── Follow ─────────────

function FollowView({
  task,
  flow,
  titleOf,
  onOpenTask,
  onEdit,
}: {
  task: Task;
  flow: Flow;
  titleOf: (id: string) => string | null;
  onOpenTask: (id: string) => void;
  onEdit: () => void;
}) {
  const { flows } = useServices();
  const [follow, setFollow] = useState<FlowFollow>(() => validFollow(flow, task.follow));
  const [history, setHistory] = useState<FlowFollow[]>([]);
  const [showChart, setShowChart] = useState(false);
  // Moved on another device: follow it there.
  useEffect(() => {
    const saved = validFollow(flow, task.follow);
    if (!same(saved, follow)) setFollow(saved);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(task.follow ?? null)]);

  const go = (next: FlowFollow, keepHistory = true) => {
    if (keepHistory) setHistory([...history.slice(-199), follow]);
    else setHistory([]);
    setFollow(next);
    void flows.follow(task.id, next).catch((err: unknown) => console.error(err));
  };

  const back = () => {
    const prev = history.at(-1);
    if (!prev) return;
    setHistory(history.slice(0, -1));
    setFollow(prev);
    void flows.follow(task.id, prev).catch((err: unknown) => console.error(err));
  };

  if (!hasFlow(flow)) {
    return (
      <div className="empty">
        <p>No steps yet.</p>
        <button className="primary" onClick={onEdit}>
          Write the steps
        </button>
      </div>
    );
  }

  const v = followView(flow, follow);
  const where = v.kind === "finished" ? [] : v.path.map((n) => (n.kind === "loop" ? loopLabel(n) : nodeLabel(n)));
  const linked = v.kind === "node" && v.node.linkTaskId ? titleOf(v.node.linkTaskId) : null;
  const top = follow.frames.at(-1)!;

  return (
    <div className="flow-follow">
      {where.length > 0 && (
        <p className="follow-where" aria-label="Inside">
          {where.join(" › ")}
        </p>
      )}
      <section className={`follow-card ${v.kind === "node" ? `kind-${v.node.kind}` : v.kind}`} aria-live="polite">
        {v.kind === "node" && v.node.kind === "step" && (
          <>
            <h3>{nodeLabel(v.node)}</h3>
            {v.node.note?.trim() && <p className="follow-note">{v.node.note}</p>}
            {v.node.linkTaskId && (
              <button className="ghost small" disabled={!linked} onClick={() => onOpenTask(v.node.linkTaskId!)}>
                ↗ {linked ? `Open "${linked}"` : "Linked task was deleted"}
              </button>
            )}
            <div className="follow-buttons">
              <button className="primary big" onClick={() => go(followNext(flow, follow))}>
                {v.node.sub?.length ? `Start its ${v.node.sub.length} sub-step${v.node.sub.length === 1 ? "" : "s"}` : "Next"}
              </button>
            </div>
          </>
        )}
        {v.kind === "node" && v.node.kind === "decision" && (
          <>
            <p className="follow-kind">Question</p>
            <h3>{nodeLabel(v.node)}</h3>
            {v.node.note?.trim() && <p className="follow-note">{v.node.note}</p>}
            <div className="follow-buttons">
              <button className="primary big" onClick={() => go(followAnswer(flow, follow, "yes"))}>
                Yes
              </button>
              <button className="primary big" onClick={() => go(followAnswer(flow, follow, "no"))}>
                No
              </button>
            </div>
          </>
        )}
        {v.kind === "node" && v.node.kind === "loop" && (
          <>
            <p className="follow-kind">Loop</p>
            <h3>{loopLabel(v.node)}</h3>
            {v.node.note?.trim() && <p className="follow-note">{v.node.note}</p>}
            <div className="follow-buttons">
              <button className="primary big" onClick={() => go(followNext(flow, follow))}>
                {v.node.body?.length ? "Start round 1" : "Next"}
              </button>
            </div>
          </>
        )}
        {v.kind === "loopEnd" && <LoopEnd loop={v.loop} round={v.round} onAgain={() => go(followAgain(flow, follow))} onDone={() => go(followDone(flow, follow))} />}
        {v.kind === "finished" && (
          <>
            <h3>All steps done</h3>
            <p className="follow-note">You went through every step of “{task.title}”.</p>
            <div className="follow-buttons">
              <button className="primary big" onClick={() => go(START, false)}>
                Start again
              </button>
            </div>
          </>
        )}
      </section>
      {top.branch === "body" && v.kind === "node" && (
        <p className="hint follow-round">
          Round {(top.round ?? 0) + 1}
          {(() => {
            const loop = findNode(flow.nodes, top.node ?? "");
            return loop?.times ? ` of ${loop.times}` : "";
          })()}
        </p>
      )}
      <div className="follow-foot">
        <button className="ghost small" disabled={!history.length} onClick={back}>
          Back
        </button>
        <button className="ghost small" disabled={atStart(follow)} onClick={() => go(START, false)}>
          Reset
        </button>
        <button className="ghost small" aria-pressed={showChart} onClick={() => setShowChart(!showChart)}>
          {showChart ? "Hide chart" : "Show chart"}
        </button>
      </div>
      {showChart && <FollowChart flow={flow} follow={follow} titleOf={titleOf} />}
    </div>
  );
}

function LoopEnd({ loop, round, onAgain, onDone }: { loop: FlowNode; round: number; onAgain: () => void; onDone: () => void }) {
  const left = roundsLeft(loop, round);
  if (left === null) {
    return (
      <>
        <p className="follow-kind">End of round {round}</p>
        <h3>{loop.text.trim() ? `${loop.text.trim()}?` : "Done repeating?"}</h3>
        <div className="follow-buttons">
          <button className="primary big" onClick={onDone}>
            Yes, done
          </button>
          <button className="primary big" onClick={onAgain}>
            No, again
          </button>
        </div>
      </>
    );
  }
  return (
    <>
      <p className="follow-kind">{loopLabel(loop)}</p>
      <h3>
        Round {round} of {loop.times} done
      </h3>
      <div className="follow-buttons">
        {left > 0 ? (
          <>
            <button className="primary big" onClick={onAgain}>
              Round {round + 1} of {loop.times}
            </button>
            <button className="ghost" onClick={onDone}>
              Stop the loop
            </button>
          </>
        ) : (
          <button className="primary big" onClick={onDone}>
            Continue
          </button>
        )}
      </div>
    </>
  );
}

/** The chart of the list Follow is in, its step highlighted. */
function FollowChart({ flow, follow, titleOf }: { flow: Flow; follow: FlowFollow; titleOf: (id: string) => string | null }) {
  const frames = follow.frames;
  // The innermost sub-step list Follow is in (decision branches and loops are drawn inside their chart).
  let nodes = flow.nodes;
  let list = flow.nodes;
  for (const f of frames.slice(1)) {
    const holder = findNode(flow.nodes, f.node ?? "");
    if (!holder) break;
    if (f.branch === "sub") nodes = holder.sub ?? [];
    list = holder[f.branch as "sub" | "yes" | "no" | "body"] ?? [];
  }
  const top = frames.at(-1)!;
  const current = list[top.index]?.id;
  const layout = useMemo(() => layoutFlow(nodes), [nodes]);
  return <Chart layout={layout} zoom={0.8} titleOf={titleOf} {...(current ? { current } : {})} />;
}
