import { z } from "zod";

/**
 * APP CONFIG: the thresholds every device uses, kept on the SERVER in a JSON
 * file (app-config.json in its data folder) and sent to the devices, so no
 * threshold is written in the app's code. Edit the file (or the server
 * portal) and devices pick it up on their next sync.
 *
 *   deviation.thresholdPercent  the red line on Deviation; a log above it asks for a reason
 *   focus.thresholdCount        the red line on Focus sits at 100 / count
 *   focus.windowMinutes         length of one focus window (windows start at local midnight)
 */
export const AppConfigSchema = z.strictObject({
  deviation: z.strictObject({
    thresholdPercent: z.number().min(0).max(100),
  }),
  focus: z.strictObject({
    thresholdCount: z.int().min(1).max(1000),
    windowMinutes: z.int().min(1).max(24 * 60),
  }),
});
export type AppConfig = z.infer<typeof AppConfigSchema>;
