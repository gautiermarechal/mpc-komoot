"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import ElevationChart from "../components/ElevationChart";
import SavedItineraries from "../components/SavedItineraries";
import WaypointList from "../components/WaypointList";
import { slugify } from "../src/core/geo";
import type {
  Activity,
  ItinerarySummary,
  SavedItinerary,
  TrackPoint,
  Waypoint
} from "../src/core/types";

const RouteMap = dynamic(() => import("../components/RouteMap"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full items-center justify-center text-sm text-[var(--muted)]">
      Loading map…
    </div>
  )
});

type LoadingState = "idle" | "generating" | "rerouting" | "saving";
type ActivityChoice = "auto" | Activity;

export default function Home() {
  const [prompt, setPrompt] = useState("");
  const [activityChoice, setActivityChoice] = useState<ActivityChoice>("auto");
  const [current, setCurrent] = useState<SavedItinerary | null>(null);
  const [waypoints, setWaypoints] = useState<Waypoint[]>([]);
  const [saved, setSaved] = useState<ItinerarySummary[]>([]);
  const [savedCurrentId, setSavedCurrentId] = useState<string | null>(null);
  const [hoverPoint, setHoverPoint] = useState<TrackPoint | null>(null);
  const [hoveredWaypointIndex, setHoveredWaypointIndex] = useState<number | null>(null);
  const [loading, setLoading] = useState<LoadingState>("idle");
  const [error, setError] = useState<string | null>(null);
  const rerouteTimer = useRef<number | undefined>(undefined);
  const rerouteSeq = useRef(0);

  const isBusy = loading !== "idle";

  const refreshSaved = useCallback(async () => {
    try {
      const response = await fetch("/api/itineraries");
      const payload = (await response.json()) as { itineraries?: ItinerarySummary[] };
      setSaved(payload.itineraries ?? []);
    } catch {
      // Listing failures are non-fatal; the panel just keeps its last state.
    }
  }, []);

  useEffect(() => {
    void refreshSaved();
  }, [refreshSaved]);

  useEffect(() => {
    return () => {
      if (rerouteTimer.current !== undefined) window.clearTimeout(rerouteTimer.current);
    };
  }, []);

  function applyItinerary(record: SavedItinerary) {
    setCurrent(record);
    setWaypoints(record.waypoints);
    setHoverPoint(null);
    setHoveredWaypointIndex(null);
  }

  async function handleGenerate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    cancelPendingReroute();
    setLoading("generating");
    setError(null);
    try {
      const response = await fetch("/api/itinerary", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt,
          activity: activityChoice === "auto" ? undefined : activityChoice
        })
      });
      const payload = (await response.json()) as SavedItinerary & { error?: string };
      if (!response.ok) throw new Error(payload.error ?? "Could not create the itinerary.");
      applyItinerary(payload);
      setSavedCurrentId(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create the itinerary.");
    } finally {
      setLoading("idle");
    }
  }

  const reroute = useCallback(
    async (nextWaypoints: Waypoint[]) => {
      if (!current || nextWaypoints.length < 2) return;
      setLoading("rerouting");
      setError(null);
      try {
        const response = await fetch("/api/itinerary/reroute", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: current.name,
            activity: current.activity,
            waypoints: nextWaypoints,
            prompt: current.prompt
          })
        });
        const payload = (await response.json()) as SavedItinerary & { error?: string };
        if (!response.ok) throw new Error(payload.error ?? "Could not recalculate the route.");
        applyItinerary(payload);
        setSavedCurrentId(null);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : "Could not recalculate the route.");
      } finally {
        setLoading("idle");
      }
    },
    [current]
  );

  function cancelPendingReroute() {
    rerouteSeq.current += 1;
    if (rerouteTimer.current !== undefined) {
      window.clearTimeout(rerouteTimer.current);
      rerouteTimer.current = undefined;
    }
  }

  function updateWaypoints(nextWaypoints: Waypoint[]) {
    setWaypoints(nextWaypoints);
    if (rerouteTimer.current !== undefined) window.clearTimeout(rerouteTimer.current);
    const seq = rerouteSeq.current;
    rerouteTimer.current = window.setTimeout(() => {
      if (seq !== rerouteSeq.current) return;
      void reroute(nextWaypoints);
    }, 600);
  }

  function addWaypointFromMap(point: TrackPoint) {
    if (!current) return;
    const insert: Waypoint = { ...point, name: `Point ${waypoints.length + 1}` };
    const nextWaypoints =
      waypoints.length < 2
        ? [...waypoints, insert]
        : [...waypoints.slice(0, -1), insert, waypoints[waypoints.length - 1]];
    updateWaypoints(nextWaypoints);
  }

  function moveWaypoint(index: number, point: TrackPoint) {
    updateWaypoints(
      waypoints.map((waypoint, waypointIndex) =>
        waypointIndex === index
          ? { ...waypoint, lat: point.lat, lon: point.lon, ele: point.ele }
          : waypoint
      )
    );
  }

  function removeWaypoint(index: number) {
    if (waypoints.length <= 2) return;
    updateWaypoints(waypoints.filter((_, waypointIndex) => waypointIndex !== index));
  }

  async function handleSave() {
    if (!current) return;
    setLoading("saving");
    setError(null);
    try {
      const response = await fetch("/api/itineraries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...current, waypoints })
      });
      const payload = (await response.json()) as { id?: string; error?: string };
      if (!response.ok || !payload.id) throw new Error(payload.error ?? "Could not save.");
      setSavedCurrentId(payload.id);
      await refreshSaved();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save.");
    } finally {
      setLoading("idle");
    }
  }

  async function handleLoadSaved(id: string) {
    cancelPendingReroute();
    setError(null);
    try {
      const response = await fetch(`/api/itineraries/${id}`);
      const payload = (await response.json()) as SavedItinerary & { error?: string };
      if (!response.ok) throw new Error(payload.error ?? "Could not load the itinerary.");
      applyItinerary(payload);
      setSavedCurrentId(payload.id);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not load the itinerary.");
    }
  }

  async function handleDeleteSaved(id: string) {
    setError(null);
    try {
      await fetch(`/api/itineraries/${id}`, { method: "DELETE" });
      if (savedCurrentId === id) setSavedCurrentId(null);
      await refreshSaved();
    } catch {
      setError("Could not delete the itinerary.");
    }
  }

  function downloadGpx() {
    if (!current) return;
    const blob = new Blob([current.gpx], { type: "application/gpx+xml" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${slugify(current.name)}.gpx`;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <main className="flex h-screen overflow-hidden">
      <aside className="flex w-[400px] shrink-0 flex-col gap-6 overflow-y-auto border-r border-[var(--line)] bg-[var(--panel)] p-6">
        <header>
          <h1 className="text-2xl font-bold">Trace</h1>
          <p className="mt-1 text-sm text-[var(--muted)]">
            Describe a hike or a run. Get an editable route with elevation and GPX export.
          </p>
        </header>

        <form className="flex flex-col gap-3" onSubmit={handleGenerate}>
          <textarea
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            placeholder="A 12 km trail run loop from Chamonix with a big climb…"
            rows={4}
            className="resize-none rounded-xl border border-[var(--line)] bg-[var(--panel-soft)] px-3 py-2.5 text-sm outline-none placeholder:text-[var(--muted)] focus:border-[var(--accent)]"
          />
          <ActivityToggle value={activityChoice} disabled={isBusy} onChange={setActivityChoice} />
          <button
            type="submit"
            disabled={isBusy || prompt.trim().length < 5}
            className="rounded-xl bg-[var(--accent)] px-4 py-2.5 text-sm font-semibold text-[#08110d] transition hover:brightness-110 disabled:opacity-40"
          >
            {loading === "generating"
              ? "Generating…"
              : loading === "rerouting"
                ? "Rerouting…"
                : "Generate route"}
          </button>
        </form>

        {error ? (
          <p className="rounded-xl border border-[color-mix(in_srgb,var(--danger)_40%,transparent)] bg-[color-mix(in_srgb,var(--danger)_10%,transparent)] px-3 py-2 text-sm text-[var(--danger)]">
            {error}
          </p>
        ) : null}

        {current ? (
          <section className="flex flex-col gap-4">
            <div>
              <h2 className="text-lg font-semibold">{current.name}</h2>
              <p className="text-xs text-[var(--muted)]">
                {current.activity === "running" ? "Run" : "Hike"} · {current.stats.source}
              </p>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <Stat label="Distance" value={`${current.stats.distanceKm.toFixed(1)} km`} />
              <Stat
                label="Gain"
                value={
                  current.stats.elevationGainM !== undefined
                    ? `${Math.round(current.stats.elevationGainM)} m`
                    : "–"
                }
              />
              <Stat
                label="Loss"
                value={
                  current.stats.elevationLossM !== undefined
                    ? `${Math.round(current.stats.elevationLossM)} m`
                    : "–"
                }
              />
            </div>

            {current.days && current.days.length > 0 ? (
              <ul className="flex list-none flex-col gap-1 p-0 text-xs text-[var(--muted)]">
                {current.days.map((day) => (
                  <li key={day.day}>
                    Day {day.day}: {day.fromName} → {day.toName} ({day.distanceKm.toFixed(1)} km
                    {day.elevationGainM !== undefined
                      ? `, ${Math.round(day.elevationGainM)} m D+`
                      : ""}
                    )
                  </li>
                ))}
              </ul>
            ) : null}

            <div className="flex gap-2">
              <button
                type="button"
                onClick={handleSave}
                disabled={isBusy || savedCurrentId === current.id}
                className="flex-1 rounded-xl border border-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--accent)] transition hover:bg-[var(--panel-soft)] disabled:opacity-40"
              >
                {savedCurrentId === current.id ? "Saved ✓" : loading === "saving" ? "Saving…" : "Save"}
              </button>
              <button
                type="button"
                onClick={downloadGpx}
                className="flex-1 rounded-xl border border-[var(--line)] px-4 py-2 text-sm font-semibold transition hover:bg-[var(--panel-soft)]"
              >
                Download GPX
              </button>
            </div>

            {current.warnings.length > 0 ? (
              <ul className="flex list-none flex-col gap-1 p-0 text-xs text-[var(--muted)]">
                {current.warnings.map((warning) => (
                  <li key={warning}>⚠ {warning}</li>
                ))}
              </ul>
            ) : null}

            <WaypointList
              waypoints={waypoints}
              hoveredIndex={hoveredWaypointIndex}
              disabled={isBusy}
              onReorder={updateWaypoints}
              onRemove={removeWaypoint}
              onHover={setHoveredWaypointIndex}
            />
          </section>
        ) : null}

        <SavedItineraries
          itineraries={saved}
          activeId={savedCurrentId}
          disabled={isBusy}
          onLoad={handleLoadSaved}
          onDelete={handleDeleteSaved}
        />
      </aside>

      <section className="relative min-w-0 flex-1">
        <RouteMap
          points={current?.points ?? []}
          waypoints={waypoints}
          activity={current?.activity ?? (activityChoice === "running" ? "running" : "hiking")}
          hoverPoint={hoverPoint}
          hoveredWaypointIndex={hoveredWaypointIndex}
          isLoading={isBusy}
          onMapClick={addWaypointFromMap}
          onWaypointMove={moveWaypoint}
          onWaypointDelete={removeWaypoint}
          onWaypointHover={setHoveredWaypointIndex}
        />
        {current ? (
          <div className="absolute bottom-4 left-4 right-4 z-[1000] md:left-auto md:w-[560px]">
            <ElevationChart
              points={current.points}
              activity={current.activity}
              hoverPoint={hoverPoint}
              onHoverPoint={setHoverPoint}
            />
          </div>
        ) : null}
      </section>
    </main>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-[var(--line)] bg-[var(--panel-soft)] px-3 py-2">
      <p className="text-[10px] font-semibold uppercase tracking-wider text-[var(--muted)]">
        {label}
      </p>
      <p className="text-sm font-bold">{value}</p>
    </div>
  );
}

function ActivityToggle({
  value,
  disabled,
  onChange
}: {
  value: "auto" | Activity;
  disabled: boolean;
  onChange: (value: "auto" | Activity) => void;
}) {
  const options: Array<{ key: "auto" | Activity; label: string }> = [
    { key: "auto", label: "Auto" },
    { key: "hiking", label: "Hike" },
    { key: "running", label: "Run" }
  ];

  return (
    <div className="flex rounded-xl border border-[var(--line)] bg-[var(--panel-soft)] p-1">
      {options.map((option) => (
        <button
          key={option.key}
          type="button"
          disabled={disabled}
          onClick={() => onChange(option.key)}
          className={`flex-1 rounded-lg px-3 py-1.5 text-sm font-medium transition ${
            value === option.key
              ? "bg-[var(--accent)] text-[#08110d]"
              : "text-[var(--muted)] hover:text-[var(--text)]"
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
