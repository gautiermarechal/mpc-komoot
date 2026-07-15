"use client";

import {
  closestCenter,
  DndContext,
  DragEndEvent,
  DragStartEvent,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import dynamic from "next/dynamic";
import { FormEvent, useMemo, useState } from "react";

const RouteMap = dynamic(() => import("../components/RouteMap"), {
  ssr: false,
  loading: () => <div className="map-placeholder">Loading map</div>
});

type TrackPoint = {
  lat: number;
  lon: number;
  ele?: number;
};

type Waypoint = TrackPoint & {
  name: string;
};

type ItineraryStats = {
  distanceKm?: number;
  elevationGainM?: number;
  elevationLossM?: number;
  source?: string;
};

type NearbyPlace = {
  id: string;
  name: string;
  type: "refuge" | "camping";
  lat: number;
  lon: number;
  tags: Record<string, string>;
};

type ItineraryResult = {
  name: string;
  filePath: string;
  downloadFileName: string;
  gpx: string;
  message: string;
  stats: ItineraryStats;
  nearbyPlaces: NearbyPlace[];
  points: TrackPoint[];
  waypoints: Waypoint[];
  modelName?: string;
};

const defaultPrompt = "Create an 8 km loop hike from 45.9237,6.8694 with viewpoints";
const fallbackModelName = "OpenRouteService foot-hiking";

export default function Home() {
  const [prompt, setPrompt] = useState(defaultPrompt);
  const [result, setResult] = useState<ItineraryResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingState, setLoadingState] = useState<"idle" | "generating" | "rerouting">("idle");
  const [activeWaypointIndex, setActiveWaypointIndex] = useState<number | null>(null);
  const [hoveredWaypointIndex, setHoveredWaypointIndex] = useState<number | null>(null);

  const isLoading = loadingState !== "idle";
  const modelName = result?.modelName ?? fallbackModelName;

  const summary = useMemo(() => {
    if (!result) return null;
    return result.message
      .split("\n")
      .filter((line) => line && !line.startsWith("Created GPX:") && !/^Distance:|^Ascent:|^Descent:|^Source:/i.test(line));
  }, [result]);

  async function submitPrompt(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoadingState("generating");
    setError(null);

    try {
      const response = await fetch("/api/itinerary", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt })
      });
      const payload = (await response.json()) as ItineraryResult | { error?: string };

      if (!response.ok) {
        throw new Error("error" in payload && payload.error ? payload.error : "Could not create that itinerary.");
      }

      setResult(payload as ItineraryResult);
      setActiveWaypointIndex(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create that itinerary.");
    } finally {
      setLoadingState("idle");
    }
  }

  function downloadGpx() {
    if (!result) return;

    const blob = new Blob([result.gpx], { type: "application/gpx+xml" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = result.downloadFileName;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  async function updateWaypoints(nextWaypoints: Waypoint[]) {
    if (!result) return;

    setLoadingState("rerouting");
    setError(null);

    try {
      const response = await fetch("/api/itinerary", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ route: result, waypoints: nextWaypoints })
      });
      const payload = (await response.json()) as ItineraryResult | { error?: string };

      if (!response.ok) {
        throw new Error("error" in payload && payload.error ? payload.error : "Could not recalculate the itinerary.");
      }

      setResult(payload as ItineraryResult);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not recalculate the itinerary.");
    } finally {
      setLoadingState("idle");
    }
  }

  function moveWaypoint(fromIndex: number, toIndex: number) {
    if (!result || fromIndex === toIndex) return;

    const nextWaypoints = [...result.waypoints];
    const [moved] = nextWaypoints.splice(fromIndex, 1);
    nextWaypoints.splice(toIndex, 0, moved);
    void updateWaypoints(nextWaypoints);
  }

  function updateWaypointPosition(index: number, point: TrackPoint) {
    if (!result) return;

    void updateWaypoints(
      result.waypoints.map((waypoint, waypointIndex) =>
        waypointIndex === index ? { ...waypoint, lat: point.lat, lon: point.lon, ele: point.ele } : waypoint
      )
    );
  }

  return (
    <main className="app-shell">
      <section className="planner-panel" aria-label="Hiking GPX prompt">
        <div className="brand-row">
          <span className="brand-mark" aria-hidden="true" />
          <div>
            <h1>Hiking GPX Planner</h1>
            <p>Natural-language hiking prompts become Komoot-ready GPX files.</p>
          </div>
        </div>

        <form className="prompt-form" onSubmit={submitPrompt}>
          <label htmlFor="prompt">Hike prompt</label>
          <textarea
            id="prompt"
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            placeholder="Create a 12 km loop hike from 45.9237,6.8694 with viewpoints"
            rows={5}
          />
          <button type="submit" disabled={isLoading || prompt.trim().length < 5}>
            {loadingState === "generating" ? "Model thinking..." : loadingState === "rerouting" ? "Rerouting..." : "Create GPX"}
          </button>
        </form>

        {error ? <div className="status error">{error}</div> : null}

        <div className="result-block" aria-live="polite">
          {isLoading ? (
            <div className={`loading-card ${loadingState}`}>
              <div className="spinner" aria-hidden="true" />
              <div>
                <strong>{loadingState === "generating" ? "Model thinking" : "Recalculating route"}</strong>
                <span>
                  {loadingState === "generating"
                    ? `${modelName} is generating the trace.`
                    : `${modelName} is snapping the edited waypoints back to hiking trails.`}
                </span>
              </div>
            </div>
          ) : null}

          {result && !isLoading ? (
            <>
              <h2>{result.name}</h2>
              <div className="stats-grid" aria-label="Route stats">
                <Stat label="Distance" value={formatKm(result.stats.distanceKm)} />
                <Stat label="Elevation gain" value={formatMeters(result.stats.elevationGainM)} />
                <Stat label="Elevation loss" value={formatMeters(result.stats.elevationLossM)} />
                <Stat label="Source" value={result.stats.source ?? "Unknown"} />
              </div>
              <button className="download-button" type="button" onClick={downloadGpx}>
                Download GPX
              </button>
              <p className="file-path">{result.filePath}</p>
              <WaypointEditor
                activeIndex={activeWaypointIndex}
                hoveredIndex={hoveredWaypointIndex}
                onDragEnd={() => setActiveWaypointIndex(null)}
                onDragStart={setActiveWaypointIndex}
                onHover={setHoveredWaypointIndex}
                onMove={moveWaypoint}
                waypoints={result.waypoints}
              />
              {summary ? (
                <ul>
                  {summary.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              ) : null}
              <NearbyPlacesList places={result.nearbyPlaces} />
            </>
          ) : null}
        </div>
      </section>

      <section className="map-panel" aria-label="Generated route map">
        <RouteMap
          points={result?.points ?? []}
          waypoints={result?.waypoints ?? []}
          nearbyPlaces={result?.nearbyPlaces ?? []}
          isLoading={isLoading}
          hoveredWaypointIndex={hoveredWaypointIndex}
          onWaypointHover={setHoveredWaypointIndex}
          onWaypointMove={updateWaypointPosition}
        />
      </section>
    </main>
  );
}

function WaypointEditor({
  activeIndex,
  hoveredIndex,
  onDragEnd,
  onDragStart,
  onHover,
  onMove,
  waypoints
}: {
  activeIndex: number | null;
  hoveredIndex: number | null;
  onDragEnd: () => void;
  onDragStart: (index: number) => void;
  onHover: (index: number | null) => void;
  onMove: (sourceIndex: number, targetIndex: number) => void;
  waypoints: Waypoint[];
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );
  const waypointIds = useMemo(() => waypoints.map((waypoint, index) => waypointId(waypoint, index)), [waypoints]);

  if (waypoints.length === 0) return null;

  function handleDragStart(event: DragStartEvent) {
    const index = waypointIds.indexOf(String(event.active.id));
    if (index >= 0) onDragStart(index);
  }

  function handleDragEnd(event: DragEndEvent) {
    const sourceIndex = waypointIds.indexOf(String(event.active.id));
    const targetIndex = event.over ? waypointIds.indexOf(String(event.over.id)) : -1;
    onDragEnd();
    if (sourceIndex >= 0 && targetIndex >= 0 && sourceIndex !== targetIndex) onMove(sourceIndex, targetIndex);
  }

  return (
    <div className="waypoint-editor">
      <h3>Waypoints</h3>
      <DndContext
        collisionDetection={closestCenter}
        onDragCancel={onDragEnd}
        onDragEnd={handleDragEnd}
        onDragStart={handleDragStart}
        sensors={sensors}
      >
        <SortableContext items={waypointIds} strategy={verticalListSortingStrategy}>
          <ol className="waypoint-list">
            {waypoints.map((waypoint, index) => (
              <SortableWaypoint
                id={waypointIds[index]}
                index={index}
                isActive={activeIndex === index}
                isHovered={hoveredIndex === index}
                key={waypointIds[index]}
                onHover={onHover}
                waypoint={waypoint}
              />
            ))}
          </ol>
        </SortableContext>
      </DndContext>
    </div>
  );
}

function SortableWaypoint({
  id,
  index,
  isActive,
  isHovered,
  onHover,
  waypoint
}: {
  id: string;
  index: number;
  isActive: boolean;
  isHovered: boolean;
  onHover: (index: number | null) => void;
  waypoint: Waypoint;
}) {
  const { attributes, listeners, setNodeRef, transform, transition } = useSortable({ id });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition
  };

  return (
    <li
      className={[isActive ? "is-dragging" : "", isHovered ? "is-hovered" : ""].filter(Boolean).join(" ") || undefined}
      onBlur={() => onHover(null)}
      onFocus={() => onHover(index)}
      onMouseEnter={() => onHover(index)}
      onMouseLeave={() => onHover(null)}
      ref={setNodeRef}
      style={style}
    >
      <button className="waypoint-handle" type="button" aria-label={`Move ${waypoint.name}`} {...attributes} {...listeners} />
      <div>
        <strong>{waypoint.name}</strong>
        <span>
          {waypoint.lat.toFixed(5)}, {waypoint.lon.toFixed(5)}
        </span>
      </div>
    </li>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="stat-item">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function NearbyPlacesList({ places }: { places: NearbyPlace[] }) {
  const refuges = places.filter((place) => place.type === "refuge");
  const camping = places.filter((place) => place.type === "camping");

  return (
    <div className="nearby-section">
      <h3>Refuges and camping candidates</h3>
      <p>
        Found {refuges.length} refuges or shelters and {camping.length} camping candidates from OpenStreetMap near the route.
      </p>
      {places.length > 0 ? (
        <ul className="place-list">
          {places.slice(0, 12).map((place) => (
            <li key={place.id}>
              <span className={`place-dot ${place.type}`} aria-hidden="true" />
              <div>
                <strong>{place.name}</strong>
                <span>{place.type === "refuge" ? "Refuge or shelter" : "Camping candidate"}</span>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p>No refuge or camping candidates were found near this route.</p>
      )}
    </div>
  );
}

function formatKm(value: number | undefined): string {
  return value === undefined ? "n/a" : `${value.toFixed(1)} km`;
}

function formatMeters(value: number | undefined): string {
  return value === undefined ? "n/a" : `${Math.round(value)} m`;
}

function waypointId(waypoint: Waypoint, index: number): string {
  return `${index}:${waypoint.name}:${waypoint.lat.toFixed(7)}:${waypoint.lon.toFixed(7)}`;
}
