import { createContext, useContext, useRef, type MouseEvent, type PointerEvent } from "react";

/** Opens a task's FLOWCHART page (provided by the app shell). */
export const FlowOpener = createContext<((taskId: string) => void) | null>(null);

const DOUBLE_TAP_MS = 350;
const SLOP_PX = 12;

/** Inside a button, link or field: not a tap on the card itself. */
const onControl = (e: { target: EventTarget }) => e.target instanceof Element && !!e.target.closest("button, a, input, select, textarea");

/**
 * Double-click (mouse) or double-tap (touch, pen) on a task card opens its
 * flowchart. A press-and-hold still drags: a drag never counts as a tap.
 */
export function useOpenFlow(taskId: string, enabled: boolean) {
  const open = useContext(FlowOpener);
  return useDoubleTap(open && enabled ? () => open(taskId) : null);
}

/**
 * Handlers that call `onOpen` on a double-click (mouse) or a double-tap
 * (touch, pen) on the element itself (not on a button or field inside it).
 * A drag or a scroll never counts as a tap. Null: no handlers.
 */
export function useDoubleTap(onOpen: (() => void) | null) {
  const last = useRef<{ at: number; x: number; y: number } | null>(null);
  const down = useRef<{ at: number; x: number; y: number } | null>(null);
  if (!onOpen) return {};
  return {
    onDoubleClick: (e: MouseEvent) => {
      if (onControl(e)) return;
      e.preventDefault();
      onOpen();
    },
    onPointerDown: (e: PointerEvent) => {
      if (e.pointerType !== "mouse") down.current = { at: e.timeStamp, x: e.clientX, y: e.clientY };
    },
    onPointerUp: (e: PointerEvent) => {
      const d = down.current;
      down.current = null;
      if (e.pointerType === "mouse" || !d || onControl(e)) return;
      // A tap: short, and the finger stayed put (else it was a drag or a scroll).
      if (e.timeStamp - d.at > 300 || Math.hypot(e.clientX - d.x, e.clientY - d.y) > SLOP_PX) {
        last.current = null;
        return;
      }
      const prev = last.current;
      if (prev && e.timeStamp - prev.at < DOUBLE_TAP_MS && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < SLOP_PX * 2) {
        last.current = null;
        e.preventDefault();
        onOpen();
      } else last.current = { at: e.timeStamp, x: e.clientX, y: e.clientY };
    },
  };
}
