/** The TIMER timeline buttons: zoom (stretch) and shift, always inside the span. */
import { describe, expect, it } from "vitest";
import { MIN_VIEW_MS, stepView } from "../src/ui/SplitBar.tsx";

const H = 3_600_000;
const span = { start: 0, end: 4 * H };

describe("stepView", () => {
  it("zooms in and out by 2 around the middle, never past the whole span or under 15 minutes", () => {
    expect(stepView(span, span, "zoomIn")).toEqual({ start: 1 * H, end: 3 * H });
    expect(stepView({ start: H, end: 3 * H }, span, "zoomOut")).toEqual(span);
    expect(stepView(span, span, "zoomOut")).toEqual(span);
    let v = span;
    for (let i = 0; i < 10; i++) v = stepView(v, span, "zoomIn");
    expect(v.end - v.start).toBe(MIN_VIEW_MS);
  });

  it("shifts by a quarter of the view, stopping at the edges", () => {
    const v = { start: H, end: 3 * H };
    expect(stepView(v, span, "left")).toEqual({ start: 0.5 * H, end: 2.5 * H });
    expect(stepView(v, span, "right")).toEqual({ start: 1.5 * H, end: 3.5 * H });
    expect(stepView({ start: 0, end: 2 * H }, span, "left")).toEqual({ start: 0, end: 2 * H });
    expect(stepView({ start: 2 * H, end: 4 * H }, span, "right")).toEqual({ start: 2 * H, end: 4 * H });
  });
});
