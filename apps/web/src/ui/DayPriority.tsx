import { useContext, useEffect, useMemo, useState, type CSSProperties, type KeyboardEvent } from "react";
import { activityKey, dayBounds, type Day, type Folder, type PlanList, type PrioritySlot, type PrioritySnapshot, type Task, type TaskMode } from "@pm/shared";
import { periodList, periodsForDay, priorityPeriods, type DayPeriod, type PriorityPeriod } from "../core/periods.ts";
import { pad2 } from "../core/views.ts";
import { useActivityHue } from "./colors.ts";
import { FlowOpener, useDoubleTap } from "./flow-opener.tsx";
import { FolderIcon, XIcon } from "./icons.tsx";
import { ScheduleDialog, type ScheduleStart } from "./ScheduleView.tsx";
import { useLive, useServices } from "./services.tsx";

const clock = (t: number) => {
  const d = new Date(t);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};
/** 24:00 for the end of the day, like logs. */
const endClock = (t: number, dayEnd: number) => (t >= dayEnd ? "24:00" : clock(t));

/** A day's lists are numbered in time order: "Priority card 1", "Priority card 2"… */
const cardName = (n: number) => `Priority card ${n}`;

/** Enter or Space opens, like a button. */
const keyOpen = (open: () => void) => (e: KeyboardEvent) => {
  if (e.key !== "Enter" && e.key !== " ") return;
  e.preventDefault();
  open();
};

const longWhen = (t: number) =>
  `${new Date(t).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })} ${clock(t)}`;

/**
 * A day's PRIORITY LISTS, shown like its logs: a 24-hour bar with a block
 * per list in force, and a CARD per list: its time range and "Priority card
 * N" (numbered per day, in time order). Today also shows the slots still to
 * come, a future day its scheduled slots (tagged "Scheduled"). Double-click
 * (double-tap) one to see the whole ranked list, restore it as the current
 * list, or schedule it again; a scheduled one opens its schedule.
 */
export function DayPriority({ day }: { day: Day }) {
  const data = useLive(
    async (s): Promise<Data> => ({
      history: await s.store.listHistory(),
      slots: await s.store.listSlots(),
      tasks: await s.store.listTasks(),
      allTasks: await s.store.listAllTasks(),
      folders: await s.store.listFolders(),
    }),
    [],
  );
  const hue = useActivityHue();
  const [now, setNow] = useState(() => Date.now());
  const [open, setOpen] = useState<{ period: PriorityPeriod; n: number } | null>(null);
  const [schedule, setSchedule] = useState<ScheduleStart | null>(null);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  const periods = useMemo(() => (data ? priorityPeriods(data.history, data.slots, now) : []), [data, now]);
  if (!data) return null;
  const pieces = periodsForDay(periods, day, now);
  const { start: dayStart, end: dayEnd } = dayBounds(day);
  const len = dayEnd - dayStart;
  const pct = (t: number) => `${((Math.min(Math.max(t, dayStart), dayEnd) - dayStart) / len) * 100}%`;
  const nowOnDay = now >= dayStart && now < dayEnd;

  /** Its time on this day: "11:00–13:00", "09:02–now" for the list in force today. */
  const range = (x: DayPeriod) => `${clock(x.start)}–${x.period.toMs === null && nowOnDay ? "now" : endClock(x.end, dayEnd)}`;
  const pick = (x: DayPeriod, n: number) => {
    if (x.period.kind === "scheduled" && x.period.slotId) setSchedule({ kind: "edit", slotId: x.period.slotId });
    else setOpen({ period: x.period, n });
  };

  return (
    <div className="day-priority">
      <div className="prio-bar" role="group" aria-label="Priority lists over this day's 24 hours">
        {pieces.map((x, i) => (
          <BarBlock
            key={x.period.key}
            kind={x.period.kind}
            style={
              {
                left: pct(x.start),
                width: `max(4px, calc(${pct(x.end)} - ${pct(x.start)}))`,
                "--hue": hue(x.period.titles[0] ?? ""),
              } as CSSProperties
            }
            label={`${cardName(i + 1)}, ${range(x)}`}
            onOpen={() => pick(x, i + 1)}
          />
        ))}
        {nowOnDay && <span className="prio-now" style={{ left: pct(now) }} aria-hidden="true" />}
      </div>
      <div className="prio-ticks" aria-hidden="true">
        <span>00</span>
        <span>06</span>
        <span>12</span>
        <span>18</span>
        <span>24</span>
      </div>

      {pieces.length === 0 ? (
        <p className="empty">{dayStart > now ? "Nothing scheduled for this day." : "No priority list was in force on this day."}</p>
      ) : (
        <ul className="prio-rows" aria-label="Priority lists">
          {pieces.map((x, i) => (
            <li key={x.period.key}>
              <PriorityCard
                n={i + 1}
                range={range(x)}
                scheduled={x.period.kind === "scheduled"}
                hue={hue(x.period.titles[0] ?? "")}
                onOpen={() => pick(x, i + 1)}
              />
            </li>
          ))}
        </ul>
      )}

      {open && (
        <PeriodDetail
          period={open.period}
          name={cardName(open.n)}
          data={data}
          onClose={() => setOpen(null)}
          onSchedule={(list) => {
            setOpen(null);
            setSchedule({ kind: "new", list });
          }}
        />
      )}
      {schedule && <ScheduleDialog start={schedule} onClose={() => setSchedule(null)} />}
    </div>
  );
}

interface Data {
  history: PrioritySnapshot[];
  slots: PrioritySlot[];
  /** Live tasks (for Restore), and every task kept, deleted ones included (for the links). */
  tasks: Task[];
  allTasks: Task[];
  folders: Folder[];
}

/** One list on the day: its time and "Priority card N". Double-click (double-tap) or Enter opens it. */
function PriorityCard({ n, range, scheduled, hue, onOpen }: { n: number; range: string; scheduled: boolean; hue: number; onOpen: () => void }) {
  const tap = useDoubleTap(onOpen);
  return (
    <div
      role="button"
      tabIndex={0}
      className={`prio-row ${scheduled ? "scheduled" : ""}`}
      aria-label={`${cardName(n)}, ${range}${scheduled ? ", scheduled" : ""}. Double-click to open`}
      title="Double-click to open"
      onKeyDown={keyOpen(onOpen)}
      {...tap}
    >
      <span className="prio-time">{range}</span>
      <span className="prio-kind">
        <span className="swatch" style={{ "--hue": hue } as CSSProperties} aria-hidden="true" />
        {cardName(n)}
        {scheduled && <span className="prio-tag">Scheduled</span>}
      </span>
    </div>
  );
}

/** A list's block on the 24-hour bar; double-click (double-tap) opens it like its card. */
function BarBlock({ kind, style, label, onOpen }: { kind: string; style: CSSProperties; label: string; onOpen: () => void }) {
  const tap = useDoubleTap(onOpen);
  return (
    <span role="button" tabIndex={0} className={`prio-block ${kind}`} style={style} aria-label={label} title={label} onKeyDown={keyOpen(onOpen)} {...tap} />
  );
}

/**
 * One past list: its time and every item with its rank; restore it or
 * schedule it again. Each task that is still kept (live or soft-deleted)
 * opens its task window; one gone for good shows "removed". Each task shows
 * whether it was sync or async then (when known).
 */
function PeriodDetail({
  period: p,
  name,
  data,
  onClose,
  onSchedule,
}: {
  period: PriorityPeriod;
  name: string;
  data: Data;
  onClose: () => void;
  onSchedule: (list: PlanList) => void;
}) {
  const { priority } = useServices();
  const openTask = useContext(FlowOpener);
  const [asking, setAsking] = useState(false);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const list = periodList(p, data.slots, data.tasks, data.folders);
  const folderIds = new Set(data.folders.map((f) => f.id));
  const allById = new Map(data.allTasks.map((t) => [t.id, t]));
  const isFolder = (i: number) => !!p.folderIds?.[i];
  /** The task item `i` was, if it is still kept (an older list: a task with its title, live first). */
  const taskOf = (i: number): Task | undefined => {
    const id = p.taskIds?.[i];
    if (id) return allById.get(id);
    if (p.taskIds) return undefined;
    const k = activityKey(p.titles[i]!);
    return data.tasks.find((t) => activityKey(t.title) === k) ?? data.allTasks.find((t) => activityKey(t.title) === k);
  };
  /**
   * Sync/async as it was: saved with the list (newer lists), or, for an
   * older list, "async" where tasks shared a rank (an async row); a task
   * alone in an older list gets no tag.
   */
  const modeAt = (i: number): TaskMode | null => {
    if (isFolder(i)) return null;
    if (p.modes) return p.modes[i] ?? null;
    return p.ranks.filter((r) => r === p.ranks[i]).length > 1 ? "async" : null;
  };
  const when =
    p.toMs === null ? `${longWhen(p.fromMs)} – now` : `${longWhen(p.fromMs)} – ${new Date(p.toMs).toDateString() === new Date(p.fromMs).toDateString() ? clock(p.toMs) : longWhen(p.toMs)}`;

  const restore = async () => {
    setBusy(true);
    try {
      await priority.restoreList(list);
      setDone(true);
      setAsking(false);
    } catch (err) {
      console.error(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal period-modal" role="dialog" aria-modal="true" aria-label={name}>
        <div className="modal-head">
          <h2>{name}</h2>
          <button className="icon" aria-label="Close" onClick={onClose}>
            <XIcon />
          </button>
        </div>
        <p className="period-when">{when}</p>
        <ol className="period-list" aria-label="Ranked list">
          {p.titles.map((t, i) => {
            const rank = <span className="period-rank">#{p.ranks[i]}</span>;
            if (isFolder(i)) {
              return (
                <li key={`${t}:${i}`}>
                  {rank}
                  <span className="period-title">
                    <span className="period-folder" aria-label="Folder">
                      <FolderIcon />
                    </span>
                    {t}
                  </span>
                  {!folderIds.has(p.folderIds![i]!) && <span className="muted period-gone">deleted</span>}
                </li>
              );
            }
            const task = taskOf(i);
            const deleted = task?.deletedAt != null;
            return (
              <li key={`${t}:${i}`}>
                {rank}
                {task && openTask ? (
                  <button
                    type="button"
                    className="period-title period-link"
                    title={deleted ? "Open the deleted task (it can be restored there)" : "Open the task"}
                    onClick={() => {
                      onClose();
                      openTask(task.id);
                    }}
                  >
                    {t}
                  </button>
                ) : (
                  <span className="period-title">{t}</span>
                )}
                {deleted && <span className="muted period-gone">deleted</span>}
                {!task && <span className="muted period-gone">removed</span>}
                {modeAt(i) && <span className={`period-mode ${modeAt(i)}`}>{modeAt(i)}</span>}
              </li>
            );
          })}
        </ol>
        {done ? (
          <p className="notice" role="status">
            Restored as your current list. Press ✓ in Priority when you want scores to use it.
          </p>
        ) : asking ? (
          <div className="period-ask">
            <p>
              Replace the list shown in Priority with this one? Tasks and folders deleted since drop out, and what is on
              the list now but not in this one leaves it. Scores keep the last confirmed list until you press ✓.
            </p>
            <div className="row">
              <button type="button" className="primary" disabled={busy || list.entries.length === 0} onClick={() => void restore()}>
                Restore
              </button>
              <button type="button" className="ghost" onClick={() => setAsking(false)}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div className="row period-actions">
            <button type="button" className="primary" disabled={list.entries.length === 0} onClick={() => setAsking(true)}>
              Restore as current
            </button>
            <button type="button" className="ghost" disabled={list.entries.length === 0} onClick={() => onSchedule(list)}>
              Schedule this list again
            </button>
          </div>
        )}
        {list.entries.length === 0 && <p className="hint">None of these tasks or folders exist any more.</p>}
      </div>
    </div>
  );
}
