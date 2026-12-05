/**
 * Settings you can change by hand. Edit a value, rebuild, and every screen
 * that uses it follows (past focus scores are recalculated from the logs).
 */

const MINUTE = 60_000;

/**
 * FOCUS: each window of time gets a COUNT (see `focusCount` in
 * packages/shared/src/metrics.ts) and a score of 100 / count.
 *   - sync tasks:  +1 for every stretch of work (every switch into one)
 *   - async tasks: +1 for every DIFFERENT task
 *   - an unlogged gap: +1
 */
export const FOCUS = {
  /** Length of one focus window. Windows start at local midnight (1 hour = clock hours). */
  windowMs: 60 * MINUTE,
  /** The COUNT at the edge of acceptable focus: the red line sits at 100 / thresholdCount. */
  thresholdCount: 3,
} as const;

/** DEVIATION: the red line, in percent (0% = you did your top priority). */
export const DEVIATION = {
  thresholdPercent: 0,
} as const;

/** Where REMINDER cards go when a deviation reason is skipped (a top-level folder in Tasks). */
export const REASON_FOLDER_NAME = "deviation reasons";
