import type { AppConfig } from "@pm/shared";
import { AppConfigStore } from "../../src/core/app-config.ts";

/** Thresholds for tests (the app itself only ever gets them from the server). */
export const TEST_CONFIG: AppConfig = { deviation: { thresholdPercent: 15 }, focus: { thresholdCount: 3, windowMinutes: 60 } };

/** A config store that already holds `config`. */
export const testConfigStore = (config: AppConfig = TEST_CONFIG) => new AppConfigStore({ api: { getConfig: async () => config }, initial: config });
