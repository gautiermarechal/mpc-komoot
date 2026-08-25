"use client";

import type { ItinerarySummary } from "../src/core/types";

export default function SavedItineraries({
  itineraries,
  activeId,
  disabled,
  onLoad,
  onDelete
}: {
  itineraries: ItinerarySummary[];
  activeId: string | null;
  disabled: boolean;
  onLoad: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  return (
    <section>
      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-[var(--muted)]">
        Saved itineraries
      </h3>
      {itineraries.length === 0 ? (
        <p className="text-sm text-[var(--muted)]">
          Nothing saved yet. Generate a route, then hit Save.
        </p>
      ) : (
        <ul className="flex list-none flex-col gap-1.5 p-0">
          {itineraries.map((itinerary) => (
            <li
              key={itinerary.id}
              className={`flex items-center gap-3 rounded-xl border px-3 py-2 ${
                itinerary.id === activeId
                  ? "border-[var(--accent)] bg-[var(--panel-soft)]"
                  : "border-[var(--line)] bg-[var(--panel)]"
              }`}
            >
              <button
                type="button"
                className="min-w-0 flex-1 text-left disabled:opacity-50"
                disabled={disabled}
                onClick={() => onLoad(itinerary.id)}
              >
                <p className="truncate text-sm font-medium">{itinerary.name}</p>
                <p className="text-xs text-[var(--muted)]">
                  {itinerary.activity === "running" ? "Run" : "Hike"} ·{" "}
                  {itinerary.distanceKm.toFixed(1)} km
                  {itinerary.elevationGainM !== undefined
                    ? ` · ${Math.round(itinerary.elevationGainM)} m D+`
                    : ""}
                </p>
              </button>
              <button
                type="button"
                aria-label={`Delete ${itinerary.name}`}
                className="rounded-lg px-2 py-1 text-[var(--muted)] hover:text-[var(--danger)] disabled:opacity-30"
                disabled={disabled}
                onClick={() => onDelete(itinerary.id)}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
