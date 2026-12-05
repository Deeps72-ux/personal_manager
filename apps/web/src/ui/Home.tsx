/**
 * HOME: the start screen on every launch (and when the logo is pressed).
 *
 *   ┌────────┐ ┌────────┐ ┌────────┐
 *   │   ☰    │ │   ≡    │ │   📅   │      click / tap a tile
 *   │ Tasks  │ │Priority│ │  Log   │  ──► opens that section
 *   └────────┘ └────────┘ └────────┘
 *   ┌────────┐ ┌────────┐
 *   │   ⏱    │ │   📈   │
 *   │ Timer  │ │Insights│
 *   └────────┘ └────────┘
 */
import type { Feature } from "./features.tsx";

export function Home({ features, open }: { features: readonly Feature[]; open: (id: string) => void }) {
  return (
    <section className="home" aria-label="Home">
      <div className="home-tiles">
        {features.map(({ id, label, Icon }) => (
          <button key={id} type="button" className="home-tile" onClick={() => open(id)}>
            <span className="home-tile-icon" aria-hidden>
              <Icon />
            </span>
            <span className="home-tile-label">{label}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
