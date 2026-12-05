/**
 * HOME: the start screen on every launch (and when the logo is pressed).
 *
 *   ┌────────┐ ┌────────┐ ┌────────┐
 *   │   ☰    │ │   ≡    │ │   📅   │      double-click / double-tap a tile
 *   │ Tasks  │ │Priority│ │  Log   │  ──► opens that section
 *   └────────┘ └────────┘ └────────┘      (Enter too, for the keyboard)
 *   ┌────────┐ ┌────────┐
 *   │   ⏱    │ │   📈   │                a single tap does nothing
 *   │ Timer  │ │Insights│
 *   └────────┘ └────────┘
 */
import type { KeyboardEvent } from "react";
import type { Feature } from "./features.tsx";
import { useDoubleTap } from "./flow-opener.tsx";

export function Home({ features, open }: { features: readonly Feature[]; open: (id: string) => void }) {
  return (
    <section className="home" aria-label="Home">
      <div className="home-tiles">
        {features.map((f) => (
          <Tile key={f.id} feature={f} open={() => open(f.id)} />
        ))}
      </div>
      <p className="home-hint">Double-click or double-tap a tile to open it.</p>
    </section>
  );
}

function Tile({ feature: { label, Icon }, open }: { feature: Feature; open: () => void }) {
  const tap = useDoubleTap(open);
  return (
    <div
      className="home-tile"
      role="button"
      tabIndex={0}
      aria-label={label}
      title={`Double-click to open ${label}`}
      onKeyDown={(e: KeyboardEvent) => {
        if (e.key === "Enter") {
          e.preventDefault();
          open();
        }
      }}
      {...tap}
    >
      <span className="home-tile-icon" aria-hidden>
        <Icon />
      </span>
      <span className="home-tile-label">{label}</span>
    </div>
  );
}
