// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { activeFeatures, FEATURES, type Feature } from "../src/ui/features.tsx";

const stub = (id: string, extra: Partial<Feature> = {}): Feature => ({
  id,
  label: id,
  Icon: () => <svg />,
  View: () => <div>{id}</div>,
  ...extra,
});

describe("feature registry", () => {
  it("ships Tasks, Priority, Log, Timer and Insights", () => {
    expect(FEATURES.map((f) => f.id)).toEqual(["tasks", "priority", "log", "timer", "insights"]);
  });

  it("drops disabled features and rejects duplicate ids or an empty list", () => {
    expect(activeFeatures([stub("a"), stub("b", { enabled: false })]).map((f) => f.id)).toEqual(["a"]);
    expect(() => activeFeatures([stub("a"), stub("a")])).toThrow("Duplicate feature id: a");
    expect(() => activeFeatures([stub("a", { enabled: false })])).toThrow("No features enabled");
  });

  it('refuses "home" as a feature id (it is the start screen)', () => {
    expect(() => activeFeatures([stub("home")])).toThrow("start screen");
  });
});
