/**
 * Feature registry: the single list the app shell is built from.
 *
 * To add a feature: write its view component, then add one entry below.
 * The Home tiles, top tabs, bottom tabs and the view switch all come from
 * this list, so nothing else in the shell needs to change.
 * To turn a feature off, set `enabled: false` (or remove its entry).
 */
import type { JSX } from "react";
import { CalendarIcon, ChartIcon, ListIcon, StackIcon, TimerIcon } from "./icons.tsx";
import { InsightsView } from "./InsightsView.tsx";
import { LogView } from "./LogView.tsx";
import { PriorityView } from "./PriorityView.tsx";
import { TasksView } from "./TasksView.tsx";
import { TimerView } from "./TimerView.tsx";

/** What the shell hands every feature view. */
export interface FeatureViewProps {
  /** Switch to another feature by id (unknown or disabled ids are ignored). */
  navigate: (id: string) => void;
}

export interface Feature {
  /** Stable id (never "home": that is the start screen). */
  id: string;
  label: string;
  Icon: () => JSX.Element;
  View: (props: FeatureViewProps) => JSX.Element;
  /** Defaults to true. */
  enabled?: boolean;
}

export const FEATURES: readonly Feature[] = [
  { id: "tasks", label: "Tasks", Icon: ListIcon, View: () => <TasksView /> },
  {
    id: "priority",
    label: "Priority",
    Icon: StackIcon,
    View: ({ navigate }) => <PriorityView onGoToTasks={() => navigate("tasks")} />,
  },
  { id: "log", label: "Log", Icon: CalendarIcon, View: () => <LogView /> },
  { id: "timer", label: "Timer", Icon: TimerIcon, View: () => <TimerView /> },
  { id: "insights", label: "Insights", Icon: ChartIcon, View: () => <InsightsView /> },
];

/** Enabled features, with duplicate ids rejected so a bad entry fails loudly. */
export function activeFeatures(list: readonly Feature[] = FEATURES): Feature[] {
  const active = list.filter((f) => f.enabled !== false);
  const seen = new Set<string>();
  for (const f of active) {
    if (seen.has(f.id)) throw new Error(`Duplicate feature id: ${f.id}`);
    seen.add(f.id);
  }
  if (active.length === 0) throw new Error("No features enabled");
  if (seen.has("home")) throw new Error('"home" is the start screen, not a feature id');
  return active;
}
