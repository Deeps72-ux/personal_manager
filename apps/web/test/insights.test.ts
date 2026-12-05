import { describe, expect, it } from "vitest";
import { uuidv7, type LogEntry, type PriorityAt } from "@pm/shared";
import {
  MAX_VIEW_MS,
  MIN_VIEW_MS,
  clampWindow,
  deviationPoints,
  focusPoints,
  focusThreshold,
  logDeviation,
  logSlices,
  needsReason,
  matchSpan,
  spanWindow,
  timeTicks,
  weightedMean,
  windowLabel,
  zoomWindow,
} from "../src/core/insights.ts";

const row = (t: number, day: string, seconds: number, focus: number | null, deviation: number | null = null): LogEntry => ({
  id: uuidv7(t),
  day,
  seconds,
  taskTitle: "A;B;",
  focus,
  deviation,
});

const DAY = "2026-11-20";
const at = (h: number, m = 0) => new Date(2026, 10, 20, h, m).getTime();
const timed = (title: string, from: number, minutes: number, source: "timer" | "manual" = "timer"): LogEntry => ({
  id: uuidv7(from),
  day: DAY,
  seconds: minutes * 60,
  taskTitle: title,
  focus: null,
  deviation: null,
  startMs: from,
  source,
});

describe("deviationPoints", () => {
  it("older ✓ rows split at midnight merge; unscored older rows are skipped", () => {
    const t = new Date(2026, 10, 6, 1, 0).getTime();
    const points = deviationPoints(
      [row(t, "2026-11-05", 3600, 50, 10), row(t, "2026-11-06", 3600, 50, 10), row(t - 5_000_000, "2026-11-05", 60, null)],
      [],
    );
    expect(points).toEqual([{ key: `d:${t}|A;B;`, t, seconds: 7200, value: 10, title: "A;B;", detail: "✓ pressed" }]);
  });

  it("a timed log (timer or manual) gets one slice per confirmed order in force while it ran, each with its #1 and own score", () => {
    const history = [
      { at: at(10), titles: ["A", "X", "B", "C"], confirmed: true },
      { at: at(10, 30), titles: ["X", "A", "B", "C"], confirmed: true },
    ];
    expect(logSlices(timed("A", at(10), 60), history).map((s) => [s.start, s.end, s.top, s.deviation])).toEqual([
      [at(10), at(10, 30), "A", 0],
      [at(10, 30), at(11), "X", 20],
    ]);
    expect(logSlices(timed("A", at(9), 30, "manual"), history).map((s) => s.deviation)).toEqual([null]); // before the history began
    const points = deviationPoints([timed("A", at(10), 60)], history);
    expect(points.map((p) => [p.t, p.value, p.seconds, p.detail])).toEqual([
      [at(10, 30), 0, 1800, "10:00 – 10:30 · priority: A"],
      [at(11), 20, 1800, "10:30 – 11:00 · priority: X"],
    ]);
  });
});

const HOUR = 60 * 60_000;

describe("focusPoints (per focus window: 1 hour by default)", () => {
  const now = at(23);
  it("one activity all hour = count 1 = 100%; every sync stretch, and every gap, adds 1", () => {
    const pts = focusPoints(
      [
        timed("A", at(9), 60), // 09:00–10:00: A only → count 1
        timed("A", at(10), 20),
        timed("B", at(10, 20), 20), // 10:00–10:40: A, B
        timed("B", at(10, 50), 10), // 10:40–10:50 gap, then B again → A, B, gap, B = count 4
      ],
      null,
      now, HOUR
    );
    expect(pts.map((p) => [p.title, p.value, p.detail])).toEqual([
      ["09:00 – 10:00", 100, "count 1"],
      ["10:00 – 11:00", 25, "count 4"],
    ]);
  });

  it("A, gap, B = 2 switches; the same activity across two logs is no switch", () => {
    const pts = focusPoints([timed("A", at(9), 20), timed("B", at(9, 40), 20), timed("C", at(11), 30), timed("c;", at(11, 30), 30)], null, now, HOUR);
    expect(pts.map((p) => p.value)).toEqual([100 / 3, 100]);
  });

  it("a log spanning hours scores in each; the running timer and the future are not scored yet", () => {
    const pts = focusPoints([timed("A", at(9, 30), 60)], at(12), at(12, 30), HOUR);
    expect(pts.map((p) => [p.title, p.value])).toEqual([
      ["09:00 – 10:00", 50], // gap 09:00–09:30, then A
      ["10:00 – 11:00", 50], // A until 10:30, then gap
    ]);
    // Hour 12 is the running timer's: nothing scored there even with a log in it.
    expect(focusPoints([timed("B", at(11, 50), 5)], at(12), at(12, 30), HOUR).map((p) => p.title)).toEqual(["11:00 – 12:00"]);
  });

  it("hours with only older untimed manual logs get no point", () => {
    const old: LogEntry = { id: uuidv7(at(20)), day: DAY, seconds: 3600, taskTitle: "old", focus: null, deviation: null };
    expect(focusPoints([old], null, now, HOUR)).toEqual([]);
  });
});

describe("focus with ASYNC tasks (the mode frozen on each log)", () => {
  const now = at(23);
  const async = (title: string, startH: number, startM: number, minutes: number): LogEntry => ({ ...timed(title, at(startH, startM), minutes), mode: "async" });

  it("async tasks add 1 per DIFFERENT task, however often you go back; sync ones per stretch", () => {
    // A B A B (all async, 15 min each): 2 different tasks → count 2 → 50%
    const ab = focusPoints([async("A", 9, 0, 15), async("B", 9, 15, 15), async("A", 9, 30, 15), async("B", 9, 45, 15)], null, now, HOUR);
    expect(ab.map((p) => [p.value, p.detail])).toEqual([[50, "count 2"]]);
    // The same, sync: 4 stretches → count 4 → 25%
    const sync = focusPoints([timed("A", at(9), 15), timed("B", at(9, 15), 15), timed("A", at(9, 30), 15), timed("B", at(9, 45), 15)], null, now, HOUR);
    expect(sync.map((p) => p.detail)).toEqual(["count 4"]);
    // One async task all hour: count 1 → 100%
    expect(focusPoints([async("A", 9, 0, 60)], null, now, HOUR).map((p) => p.value)).toEqual([100]);
  });

  it("a mixed hour: sync stretches + different async tasks + gaps", () => {
    // sync S, async A, sync S, async A, gap → S, S (2) + A (1) + gap (1) = count 4
    const pts = focusPoints([timed("S", at(9), 10), async("A", 9, 10, 10), timed("S", at(9, 20), 10), async("A", 9, 30, 10)], null, now, HOUR);
    expect(pts.map((p) => p.detail)).toEqual(["count 4"]);
  });

  it("logs without a mode (older ones) count as sync: their scores never change", () => {
    const pts = focusPoints([timed("A", at(9), 30), timed("B", at(9, 30), 30)], null, now, HOUR);
    expect(pts.map((p) => p.value)).toEqual([50]);
  });

  it("the window length is a setting: 30-minute windows from midnight", () => {
    const pts = focusPoints([timed("A", at(9), 30), timed("B", at(9, 30), 15), timed("C", at(9, 45), 15)], null, now, 30 * 60_000);
    expect(pts.map((p) => [p.title, p.detail])).toEqual([
      ["09:00 – 09:30", "count 1"],
      ["09:30 – 10:00", "count 2"],
    ]);
  });

  it("the red line sits at the focus of the threshold count", () => {
    expect(focusThreshold(3)).toBeCloseTo(100 / 3);
    expect(focusThreshold(1)).toBe(100);
  });
});

describe("needsReason / logDeviation", () => {
  const history: PriorityAt[] = [{ at: at(8), titles: ["A", "B"], confirmed: true }];
  it("asks only for a log that deviated beyond the limit and has no reason yet", () => {
    const top = timed("A", at(10), 30);
    const other = timed("B", at(10, 30), 30);
    expect(logDeviation(top, history)).toBe(0);
    expect(needsReason(top, history, undefined, 0)).toBe(false);
    const d = logDeviation(other, history)!;
    expect(d).toBeGreaterThan(0);
    expect(needsReason(other, history, undefined, 0)).toBe(true);
    expect(needsReason(other, history, undefined, d)).toBe(false); // at the limit: acceptable
    expect(needsReason(other, history, undefined, d - 1)).toBe(true);
    expect(needsReason({ ...other, reason: "a call" }, history, undefined, 0)).toBe(false);
    expect(needsReason(other, [], undefined, 0)).toBe(false); // nothing confirmed: not scored, nothing to explain
  });
});

describe("spanWindow", () => {
  const anchor = new Date(2026, 10, 19, 15, 0).getTime(); // Thu 19 Nov 2026
  it("day / week (Monday start) / month, moved by whole spans", () => {
    expect(spanWindow("day", anchor, -1)).toEqual({
      start: new Date(2026, 10, 18).getTime(),
      end: new Date(2026, 10, 19).getTime(),
    });
    expect(spanWindow("week", anchor, 0).start).toBe(new Date(2026, 10, 16).getTime());
    expect(spanWindow("month", anchor, 2)).toEqual({
      start: new Date(2027, 0, 1).getTime(),
      end: new Date(2027, 1, 1).getTime(),
    });
  });
});

describe("weightedMean", () => {
  it("weights by logged seconds", () => {
    const p = (seconds: number, value: number) => ({ key: String(value), t: 0, title: "", detail: "", seconds, value });
    expect(weightedMean([p(3000, 100), p(1000, 20)])).toBe(80);
    expect(weightedMean([])).toBeNull();
  });
});

describe("free zoom / pan", () => {
  const t0 = new Date(2026, 10, 19, 10, 0, 0).getTime();
  const win = (ms: number) => ({ start: t0, end: t0 + ms });

  it("ticks get finer as the view narrows: years → months → days → hours → minutes → seconds", () => {
    const labels = (ms: number) => timeTicks(win(ms), 8).map((t) => t.label);
    expect(labels(4 * 365 * 86_400_000)).toEqual(["2027", "2028", "2029", "2030"]);
    expect(labels(150 * 86_400_000)[0]).toBe("Dec");
    expect(labels(3 * 3600_000)).toEqual(["10:00", "10:30", "11:00", "11:30", "12:00", "12:30", "13:00"]);
    expect(labels(5 * 60_000)).toEqual(["10:00", "10:01", "10:02", "10:03", "10:04", "10:05"]);
    expect(labels(10_000)).toEqual(["10:00:00", "10:00:02", "10:00:04", "10:00:06", "10:00:08", "10:00:10"]);
    expect(timeTicks(win(10_000), 20).map((t) => t.t - t0)).toEqual([...Array(11).keys()].map((i) => i * 1000)); // 1 s least count
  });

  it("zoom keeps the anchor time in place and stops at 10 s / 10 years", () => {
    const w = win(3600_000);
    const anchor = t0 + 900_000; // a quarter in
    const z = zoomWindow(w, 0.5, anchor);
    expect(z.end - z.start).toBe(1800_000);
    expect((anchor - z.start) / (z.end - z.start)).toBeCloseTo(0.25, 9);
    expect(zoomWindow(win(20_000), 0.001).end - zoomWindow(win(20_000), 0.001).start).toBe(MIN_VIEW_MS);
    expect(zoomWindow(w, 1e9).end - zoomWindow(w, 1e9).start).toBe(MAX_VIEW_MS);
    expect(clampWindow(win(1)).end - clampWindow(win(1)).start).toBe(MIN_VIEW_MS);
  });

  it("presets are recognised; other windows get a range heading", () => {
    expect(matchSpan(spanWindow("week", t0, -3))).toBe("week");
    expect(matchSpan(win(3600_000))).toBeNull();
    expect(windowLabel(win(5 * 60_000))).toMatch(/10:00:00 – 10:05:00$/);
    expect(windowLabel(win(3 * 3600_000))).toMatch(/10:00 – 13:00$/);
  });
});
