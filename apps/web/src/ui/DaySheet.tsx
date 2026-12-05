import { useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { effectiveHistory, formatPercent, formatSeconds, LIMITS, ONE_ACTIVITY_ERROR, sumSeconds, type Day } from "@pm/shared";
import { logSlices } from "../core/insights.ts";
import { activityFolders } from "../core/folders.ts";
import { daySegments, openIndexAt, piecesToLog, TIMER_LABEL, type Segment } from "../core/split.ts";
import { dayLayout, knownSpan } from "../core/timeline.ts";
import { acceptsTyping, chipText, filterPicks, formatDayLong, pad2, pickOrder } from "../core/views.ts";
import { cardLook, useActivityHue } from "./colors.ts";
import { ChevronLeft, XIcon } from "./icons.tsx";
import { useAppConfig, useLive, useServices } from "./services.tsx";
import { FolderChip, useFolderName } from "./folder-chip.tsx";
import { SplitBar } from "./SplitBar.tsx";
import { DayPriority } from "./DayPriority.tsx";
import { PastActivitySuggestions } from "./past-activities.tsx";
import { useOptionalReasonPrompt } from "./reason-prompt.tsx";
import { LinkedTasks } from "./linked-tasks.tsx";

const FORM_ID = "day-split-form";

const clock = (t: number) => {
  const d = new Date(t);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};

/**
 * One day of the LOG.
 *
 * Its 24 hours are a SPLIT BAR: time already logged and the running TIMER
 * are locked (faded, in their activity's colour); free time is open and
 * unlogged (red). Double-tap to cut, drag the dividers, tap a piece and type
 * (or tap a task) its activity right in the bar, and save: each labeled
 * piece becomes a manual log exactly there.
 *
 * Right under it, every log is shown slice by slice, with its colour: a slice per
 * confirmed priority order in force while it ran, with that order's #1 task
 * and the slice's own deviation. Then the task cards to tap into a free
 * piece and "Log it"; the cards are left out when the day has no free time.
 *
 * A switch at the top shows the day's PRIORITY LISTS instead (DayPriority).
 */
export function DaySheet({ day, onBack }: { day: Day; onBack: () => void }) {
  const { logs } = useServices();
  const reasons = useOptionalReasonPrompt();
  const entries = useLive((s) => s.store.listLogsForDay(day), [day]);
  const timerStart = useLive((s) => s.store.timerStart(), []);
  const history = useLive(async (s) => effectiveHistory(await s.store.listHistory(), await s.store.listSlots()), []);
  const foldersOf = useLive(async (s) => activityFolders(await s.store.listFolders(), await s.store.listTasks()), []);
  const tasks = useLive(async (s) => pickOrder(await s.store.listTasks(), await s.store.listPlacements(), await s.store.listFolders()), []);
  const purgedBefore = useLive((s) => s.store.purgedBefore(), []);
  const folderName = useFolderName();
  const hue = useActivityHue();
  const input = useRef<HTMLInputElement>(null);
  // A log above this deviation (app config, from the server) needs a reason.
  const deviationLimit = useAppConfig()?.deviation.thresholdPercent;
  const [view, setView] = useState<"log" | "priority">("log");

  const layout = useMemo(() => dayLayout(day, entries ?? [], timerStart ?? null), [day, entries, timerStart]);
  // The bar starts again whenever what is taken changes (a save, a sync).
  const takenKey = JSON.stringify([...layout.busy.map((b) => [b.start, b.end])]);
  const [bar, setBar] = useState<{ key: string; segs: Segment[]; sel: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (entries === undefined || timerStart === undefined) return;
    if (bar?.key === takenKey) return;
    const segs = daySegments(day, layout);
    setBar({ key: takenKey, segs, sel: openIndexAt(segs, Date.now()) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [takenKey, entries, timerStart, day]);

  const total = sumSeconds(entries ?? []);
  const daySeconds = Math.round((layout.bounds.end - layout.bounds.start) / 1000);
  const busy = layout.busy.reduce((a, i) => a + (i.end - i.start) / 1000, 0);
  const free = Math.max(0, daySeconds - Math.round(busy));
  const locked = purgedBefore != null && day < purgedBefore;
  const sorted = [...(entries ?? [])]
    .map((e) => ({ e, span: knownSpan(e) }))
    .sort((a, b) => (a.span?.start ?? Infinity) - (b.span?.start ?? Infinity) || (a.e.id < b.e.id ? -1 : 1));

  const segs = bar?.segs ?? [];
  const sel = bar?.sel ?? -1;
  const picked = segs[sel]?.locked === null ? segs[sel] : undefined;
  const update = (next: Segment[], nextSel = sel) => bar && setBar({ ...bar, segs: next, sel: nextSel });
  // A free (unlogged) piece to fill: without one, the cards to tap can do nothing.
  const hasFree = segs.some((p) => p.locked === null);
  const labeled = segs.filter((p) => p.locked === null && p.text.trim()).length;
  // What is typed in the picked piece narrows the cards to tap.
  const typed = picked?.text ?? "";
  const shownTasks = filterPicks(tasks ?? [], typed, folderName);
  const pickTitle = (title: string) => (picked ? setText(chipText(title)) : setError("Tap a piece of the bar first"));

  const setText = (v: string) => {
    if (!picked) return;
    if (!acceptsTyping(picked.text, v, (tasks ?? []).map((t) => t.title))) {
      setError(ONE_ACTIVITY_ERROR);
      return;
    }
    update(segs.map((p, i) => (i === sel ? { ...p, text: v } : p)));
    setError(null);
  };

  const save = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!bar || saving || labeled === 0) return;
    const check = piecesToLog(segs, (tasks ?? []).map((t) => t.title));
    if (!check.ok) {
      update(segs, check.index);
      setError(check.error);
      return;
    }
    setSaving(true);
    try {
      const r = await logs.addPieces(day, segs);
      if (r.ok) {
        setError(null);
        void reasons?.ask(r.entries).catch((err: unknown) => console.error(err));
      } else setError(r.error);
    } catch (err) {
      console.error(err);
      setError("Could not save, try again");
    } finally {
      setSaving(false);
    }
  };

  // Logged entries: shown right after the timeline, before the cards to log with.
  const entryList = (
    <>
          <h3 className="section-title">
            Entries <span className="count">{entries?.length ?? 0}</span>
          </h3>
          {entries && entries.length === 0 && <p className="empty">Nothing logged for this day yet.</p>}
          <ul className="entries">
            {sorted.flatMap(({ e, span }) => {
              const slices = logSlices(e, history ?? [], foldersOf);
              const del = (
                <button
                  className="icon"
                  aria-label={`Delete ${e.taskTitle} entry`}
                  onClick={() => void logs.remove(e.id)}
                >
                  <XIcon />
                </button>
              );
              const source = e.source && <span className="entry-source muted"> · {e.source}</span>;
              const worst = Math.max(-1, ...slices.map((sl) => sl.deviation ?? -1), e.deviation ?? -1);
          const deviated = deviationLimit !== undefined && worst > deviationLimit;
              const reason =
                e.reason || deviated ? (
                  <span className="entry-reason">
                    {e.reason ? <span className="entry-meta">reason: {e.reason}</span> : <span className="entry-meta muted">no reason given</span>}
                    {reasons && (
                      <button type="button" className="ghost small" onClick={() => reasons.askFor(e.id)}>
                        {e.reason ? "Edit reason" : "Give reason"}
                      </button>
                    )}
                  </span>
                ) : null;
              const swatch = <span className="swatch" style={{ "--hue": hue(e.taskTitle) } as CSSProperties} aria-hidden="true" />;
              if (slices.length === 0) {
                const stored = e.deviation ?? null;
                return [
                  <li key={e.id} className="entry">
                    <span className="entry-secs">{span ? `${clock(span.start)}–${clock(span.end)}` : "no time"}</span>
                    <span className="entry-title">
                      {swatch}
                      {e.taskTitle}
                      {source}
                      {stored !== null && <span className="entry-meta muted">deviation {formatPercent(stored)}</span>}
                      <LinkedTasks entry={e} />
                      {reason}
                    </span>
                    <span className="entry-fmt muted">{formatSeconds(e.seconds)}</span>
                    {del}
                  </li>,
                ];
              }
              // ONE entry per log; under it, each priority order in force while it ran.
              const whole = span ?? { start: slices[0]!.start, end: slices.at(-1)!.end };
              return [
                <li key={e.id} className="entry">
                  <span className="entry-secs">
                    {clock(whole.start)}–{clock(whole.end)}
                  </span>
                  <span className="entry-title">
                    {swatch}
                    {e.taskTitle}
                    {source}
                    {slices.length === 1 ? (
                      <span className="entry-meta muted">
                        priority: {slices[0]!.top ?? "none confirmed"}
                        {slices[0]!.deviation !== null && <> · deviation {formatPercent(slices[0]!.deviation)}</>}
                      </span>
                    ) : (
                      <ul className="entry-slices" aria-label={`${e.taskTitle}: priority by time`}>
                        {slices.map((sl, k) => (
                          <li key={k} className="entry-meta muted">
                            <span className="entry-slice-time">
                              {clock(sl.start)}–{clock(sl.end)}
                            </span>{" "}
                            priority: {sl.top ?? "none confirmed"}
                            {sl.deviation !== null && <> · deviation {formatPercent(sl.deviation)}</>}
                          </li>
                        ))}
                      </ul>
                    )}
                    <LinkedTasks entry={e} />
                    {reason}
                  </span>
                  <span className="entry-fmt muted">{formatSeconds(e.seconds)}</span>
                  {del}
                </li>,
              ];
            })}
          </ul>
    </>
  );

  return (
    <section className="view daysheet">
      <div className="day-head">
        <button className="icon" onClick={onBack} aria-label="Back to calendar">
          <ChevronLeft />
        </button>
        <h2>{formatDayLong(day)}</h2>
      </div>
      <div className="day-switch" role="tablist" aria-label="Show">
        <button type="button" role="tab" aria-selected={view === "log"} className={view === "log" ? "active" : ""} onClick={() => setView("log")}>
          Log
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === "priority"}
          className={view === "priority" ? "active" : ""}
          onClick={() => setView("priority")}
        >
          Priority
        </button>
      </div>

      {view === "priority" ? (
        <DayPriority day={day} />
      ) : (
        <>

      <div className="daymeter" aria-label={`${total} seconds logged, ${free} seconds free`}>
        <div className="daymeter-text">
          <strong>{formatSeconds(total)}</strong> logged
          <span className="muted"> · {formatSeconds(free)} free</span>
        </div>
        {layout.timer && (
          <p className="hint daymeter-timer">
            The timer is running since {clock(layout.timer.start)}
            {layout.timer.start === layout.bounds.start ? " (an earlier day)" : ""}: that time is the timer's.
          </p>
        )}
      </div>

      {locked ? (
        <p className="notice">Logs before {purgedBefore} were deleted; this day is closed.</p>
      ) : (
        bar && (
          <>
          <form id={FORM_ID} className="day-split" onSubmit={(e) => void save(e)}>
            <SplitBar
              label="This day's 24 hours"
              segs={segs}
              selected={sel}
              onSelect={(i) => {
                setBar((cur) => (cur ? { ...cur, sel: i } : cur));
                setError(null);
              }}
              onChange={(next, i) => {
                update(next, i ?? Math.min(sel, next.length - 1));
                setError(null);
              }}
              hueOf={(p) => (p.locked === TIMER_LABEL ? null : hue(p.locked?.split(" / ")[0] ?? p.text))}
              input={{
                ref: input,
                label: (p) => `Activity from ${clock(p.start)} to ${clock(p.end)}`,
                placeholder: "One activity, or leave empty (unlogged)",
                maxLength: LIMITS.titleMax + 1,
                onText: setText,
              }}
            />
            {!hasFree && <p className="hint day-full">Day full · ✕ an entry below to free up time</p>}
          </form>
          {entryList}
          <div className="day-split day-pick">
            {hasFree && <PastActivitySuggestions text={typed} tasks={tasks ?? []} onPick={pickTitle} />}
            {tasks && tasks.length > 0 && shownTasks.length === 0 && typed.trim() && (
              <p className="hint pick-none">No matching tasks: it will be logged as you typed it.</p>
            )}
            {hasFree && shownTasks.length > 0 && (
              <div className="palette" aria-label="Your tasks">
                {shownTasks.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    className="chip-btn"
                    onPointerDown={(e) => e.preventDefault()}
                    onClick={() => pickTitle(t.title)}
                  >
                    <span className="chip" style={{ "--hue": cardLook(t.id).hue } as CSSProperties}>
                      <span className="chip-title">{t.title}</span>
                      <FolderChip name={folderName(t)} />
                    </span>
                  </button>
                ))}
              </div>
            )}
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <div className="row">
              <button type="submit" form={FORM_ID} className="primary" disabled={labeled === 0 || saving}>
                {labeled > 1 ? `Log ${labeled} pieces` : "Log it"}
              </button>
            </div>
          </div>
          </>
        )
      )}
      {locked && entryList}

        </>
      )}
    </section>
  );
}
