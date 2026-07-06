"use client";

import dynamic from "next/dynamic";
import { DragEvent, FormEvent, MouseEvent, useEffect, useMemo, useRef, useState } from "react";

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
  const [editableWaypoints, setEditableWaypoints] = useState<Waypoint[]>([]);
  const [newWaypoint, setNewWaypoint] = useState("");
  const [hoverPoint, setHoverPoint] = useState<TrackPoint | null>(null);
  const [hoveredWaypointIndex, setHoveredWaypointIndex] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingState, setLoadingState] = useState<"idle" | "generating" | "rerouting">("idle");
  const rerouteTimeoutRef = useRef<number | undefined>(undefined);

  const isLoading = loadingState !== "idle";
  const modelName = result?.modelName ?? fallbackModelName;

  useEffect(() => {
    if (result) setEditableWaypoints(result.waypoints);
  }, [result]);

  useEffect(() => {
    return () => {
      if (rerouteTimeoutRef.current !== undefined) window.clearTimeout(rerouteTimeoutRef.current);
    };
  }, []);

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
      setHoverPoint(null);
      setHoveredWaypointIndex(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create that itinerary.");
    } finally {
      setLoadingState("idle");
    }
  }

  async function rebuildRoute(nextWaypoints = editableWaypoints) {
    if (!result) return;
    if (nextWaypoints.length < 2) {
      setError("At least two waypoints are needed to rebuild the route.");
      return;
    }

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

  function updateWaypoints(nextWaypoints: Waypoint[], shouldReroute = true) {
    setEditableWaypoints(nextWaypoints);
    if (shouldReroute) scheduleReroute(nextWaypoints);
  }

  function scheduleReroute(nextWaypoints: Waypoint[]) {
    if (!result || nextWaypoints.length < 2) return;
    if (rerouteTimeoutRef.current !== undefined) window.clearTimeout(rerouteTimeoutRef.current);
    rerouteTimeoutRef.current = window.setTimeout(() => {
      void rebuildRoute(nextWaypoints);
    }, 700);
  }

  function addWaypointFromInput() {
    const parsed = parseCoordinateInput(newWaypoint);
    if (!parsed) {
      setError("Add a waypoint as coordinates like 44.05747,7.45188. Place-name search comes next.");
      return;
    }

    updateWaypoints([...editableWaypoints, parsed]);
    setNewWaypoint("");
    setError(null);
  }

  function addWaypointFromMap(point: TrackPoint) {
    if (!result) return;

    const waypoint = {
      ...point,
      name: `Map point ${editableWaypoints.length + 1}`
    };
    const nextWaypoints =
      editableWaypoints.length < 2
        ? [...editableWaypoints, waypoint]
        : [...editableWaypoints.slice(0, -1), waypoint, editableWaypoints[editableWaypoints.length - 1]];
    updateWaypoints(nextWaypoints);
  }

  function moveWaypoint(index: number, direction: -1 | 1) {
    const nextIndex = index + direction;
    if (nextIndex < 0 || nextIndex >= editableWaypoints.length) return;
    const next = [...editableWaypoints];
    [next[index], next[nextIndex]] = [next[nextIndex], next[index]];
    updateWaypoints(next);
  }

  function removeWaypoint(index: number) {
    const next = editableWaypoints.filter((_, currentIndex) => currentIndex !== index);
    updateWaypoints(next);
  }

  function reorderWaypoint(fromIndex: number, toIndex: number) {
    if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0) return;
    const next = [...editableWaypoints];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved);
    updateWaypoints(next);
  }

  function moveWaypointOnMap(index: number, point: TrackPoint) {
    const waypoint = editableWaypoints[index];
    if (!waypoint) return;
    const next = editableWaypoints.map((current, currentIndex) =>
      currentIndex === index ? { ...current, lat: point.lat, lon: point.lon, ele: point.ele } : current
    );
    updateWaypoints(next);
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

  return (
    <main className="min-h-screen bg-[var(--background)] md:pl-[420px]">
      <section
        className="relative z-20 flex min-h-screen flex-col gap-7 border-r border-[var(--line)] bg-[var(--panel)] p-6 shadow-[var(--shadow)] md:fixed md:inset-y-0 md:left-0 md:w-[420px] md:overflow-y-auto md:p-8"
        aria-label="Hiking GPX prompt"
      >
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
                    ? `${modelName} is interpreting the prompt and generating the trace.`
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
              <WaypointEditor
                waypoints={editableWaypoints}
                newWaypoint={newWaypoint}
                onNewWaypointChange={setNewWaypoint}
                onAddWaypoint={addWaypointFromInput}
                onMoveWaypoint={moveWaypoint}
                onReorderWaypoint={reorderWaypoint}
                onRemoveWaypoint={removeWaypoint}
                hoveredWaypointIndex={hoveredWaypointIndex}
                onHoverWaypoint={setHoveredWaypointIndex}
                onRebuildRoute={() => rebuildRoute()}
                isLoading={isLoading}
              />
              <ElevationProfile points={result.points} hoverPoint={hoverPoint} onHoverPoint={setHoverPoint} />
              <p className="file-path">{result.filePath}</p>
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

      <section
        className="map-panel relative min-h-[58vh] min-w-0 md:fixed md:inset-y-0 md:left-[420px] md:right-0 md:min-h-screen"
        aria-label="Generated route map"
      >
        <RouteMap
          points={result?.points ?? []}
          waypoints={editableWaypoints}
          nearbyPlaces={result?.nearbyPlaces ?? []}
          hoverPoint={hoverPoint}
          hoveredWaypointIndex={hoveredWaypointIndex}
          onMapClick={addWaypointFromMap}
          onWaypointMove={moveWaypointOnMap}
          onWaypointDelete={removeWaypoint}
          onWaypointHover={setHoveredWaypointIndex}
          isLoading={isLoading}
        />
      </section>
    </main>
  );
}

function WaypointEditor({
  waypoints,
  newWaypoint,
  onNewWaypointChange,
  onAddWaypoint,
  onMoveWaypoint,
  onReorderWaypoint,
  onRemoveWaypoint,
  hoveredWaypointIndex,
  onHoverWaypoint,
  onRebuildRoute,
  isLoading
}: {
  waypoints: Waypoint[];
  newWaypoint: string;
  onNewWaypointChange: (value: string) => void;
  onAddWaypoint: () => void;
  onMoveWaypoint: (index: number, direction: -1 | 1) => void;
  onReorderWaypoint: (fromIndex: number, toIndex: number) => void;
  onRemoveWaypoint: (index: number) => void;
  hoveredWaypointIndex: number | null;
  onHoverWaypoint: (index: number | null) => void;
  onRebuildRoute: () => void;
  isLoading: boolean;
}) {
  const [dragIndex, setDragIndex] = useState<number | null>(null);

  function handleDrop(event: DragEvent<HTMLLIElement>, toIndex: number) {
    event.preventDefault();
    if (dragIndex === null) return;
    onReorderWaypoint(dragIndex, toIndex);
    setDragIndex(null);
  }

  if (waypoints.length === 0) return null;

  return (
    <div className="waypoint-editor">
      <div className="section-header">
        <h3>Waypoints</h3>
        <button type="button" className="icon-button" onClick={onRebuildRoute} disabled={isLoading || waypoints.length < 2}>
          Reroute
        </button>
      </div>
      <ol className="waypoint-list">
        {waypoints.map((waypoint, index) => (
          <li
            draggable={!isLoading}
            key={`${waypoint.name}-${waypoint.lat}-${waypoint.lon}-${index}`}
            onDragStart={() => setDragIndex(index)}
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => handleDrop(event, index)}
            onDragEnd={() => setDragIndex(null)}
            onMouseEnter={() => onHoverWaypoint(index)}
            onMouseLeave={() => onHoverWaypoint(null)}
            onFocus={() => onHoverWaypoint(index)}
            onBlur={() => onHoverWaypoint(null)}
            className={[
              dragIndex === index ? "dragging" : "",
              hoveredWaypointIndex === index ? "highlighted" : ""
            ].filter(Boolean).join(" ") || undefined}
          >
            <span className={`waypoint-badge ${index === 0 ? "start" : index === waypoints.length - 1 ? "finish" : ""}`}>
              {index === 0 ? "A" : index === waypoints.length - 1 ? "B" : index}
            </span>
            <div>
              <strong>{waypoint.name}</strong>
              <span>
                {waypoint.lat.toFixed(5)}, {waypoint.lon.toFixed(5)}
              </span>
            </div>
            <div className="waypoint-actions">
              <button type="button" onClick={() => onMoveWaypoint(index, -1)} disabled={index === 0 || isLoading}>
                ↑
              </button>
              <button type="button" onClick={() => onMoveWaypoint(index, 1)} disabled={index === waypoints.length - 1 || isLoading}>
                ↓
              </button>
              <button type="button" onClick={() => onRemoveWaypoint(index)} disabled={waypoints.length <= 2 || isLoading}>
                ×
              </button>
            </div>
          </li>
        ))}
      </ol>
      <div className="add-waypoint-row">
        <input
          value={newWaypoint}
          onChange={(event) => onNewWaypointChange(event.target.value)}
          placeholder="44.05747,7.45188"
        />
        <button type="button" onClick={onAddWaypoint} disabled={isLoading}>
          Add
        </button>
      </div>
      <p className="small-note">Click the map to insert a coordinate waypoint before the finish.</p>
    </div>
  );
}

function ElevationProfile({
  points,
  hoverPoint,
  onHoverPoint
}: {
  points: TrackPoint[];
  hoverPoint: TrackPoint | null;
  onHoverPoint: (point: TrackPoint | null) => void;
}) {
  const samples = useMemo(() => buildElevationSamples(points), [points]);
  if (samples.length < 2) return null;

  const width = 320;
  const height = 120;
  const padding = 12;
  const maxDistance = samples[samples.length - 1].distanceKm || 1;
  const elevations = samples.map((sample) => sample.ele);
  const minEle = Math.min(...elevations);
  const maxEle = Math.max(...elevations);
  const eleRange = Math.max(1, maxEle - minEle);
  const pathData = samples
    .map((sample, index) => {
      const x = padding + (sample.distanceKm / maxDistance) * (width - padding * 2);
      const y = height - padding - ((sample.ele - minEle) / eleRange) * (height - padding * 2);
      return `${index === 0 ? "M" : "L"} ${x.toFixed(2)} ${y.toFixed(2)}`;
    })
    .join(" ");
  const activeIndex = hoverPoint ? nearestPointIndex(samples, hoverPoint) : undefined;
  const activeSample = activeIndex !== undefined ? samples[activeIndex] : undefined;
  const activeX = activeSample ? padding + (activeSample.distanceKm / maxDistance) * (width - padding * 2) : undefined;
  const activeY = activeSample ? height - padding - ((activeSample.ele - minEle) / eleRange) * (height - padding * 2) : undefined;

  function handleMove(event: MouseEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const svgX = ((event.clientX - rect.left) / rect.width) * width;
    const ratio = Math.min(1, Math.max(0, (svgX - padding) / (width - padding * 2)));
    const targetDistance = ratio * maxDistance;
    const nearest = samples.reduce((best, sample, index) => {
      return Math.abs(sample.distanceKm - targetDistance) < Math.abs(samples[best].distanceKm - targetDistance) ? index : best;
    }, 0);
    onHoverPoint(samples[nearest]);
  }

  return (
    <div className="elevation-card">
      <div className="section-header">
        <h3>Elevation</h3>
        <span>{Math.round(minEle)}-{Math.round(maxEle)} m</span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="Elevation profile"
        onMouseMove={handleMove}
        onMouseLeave={() => onHoverPoint(null)}
      >
        <path className="elevation-fill" d={`${pathData} L ${width - padding} ${height - padding} L ${padding} ${height - padding} Z`} />
        <path className="elevation-line" d={pathData} />
        {activeX !== undefined && activeY !== undefined ? (
          <>
            <line className="elevation-cursor" x1={activeX} x2={activeX} y1={padding} y2={height - padding} />
            <circle className="elevation-dot" cx={activeX} cy={activeY} r="4" />
          </>
        ) : null}
      </svg>
      {activeSample ? (
        <p>
          {activeSample.distanceKm.toFixed(1)} km · {Math.round(activeSample.ele)} m
        </p>
      ) : null}
    </div>
  );
}

function buildElevationSamples(points: TrackPoint[]): Array<TrackPoint & { distanceKm: number; ele: number }> {
  const samples = [];
  let distanceKm = 0;
  for (let index = 0; index < points.length; index += 1) {
    if (index > 0) distanceKm += distanceBetween(points[index - 1], points[index]);
    const elevation = points[index].ele;
    if (typeof elevation === "number") {
      samples.push({ ...points[index], distanceKm, ele: elevation });
    }
  }
  return samples;
}

function nearestPointIndex(samples: TrackPoint[], point: TrackPoint): number {
  return samples.reduce((best, sample, index) => {
    const bestDistance = Math.abs(samples[best].lat - point.lat) + Math.abs(samples[best].lon - point.lon);
    const currentDistance = Math.abs(sample.lat - point.lat) + Math.abs(sample.lon - point.lon);
    return currentDistance < bestDistance ? index : best;
  }, 0);
}

function parseCoordinateInput(value: string): Waypoint | undefined {
  const match = value.trim().match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  if (!match) return undefined;
  const lat = Number(match[1]);
  const lon = Number(match[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return undefined;
  return { lat, lon, name: `Waypoint ${lat.toFixed(3)}, ${lon.toFixed(3)}` };
}

function distanceBetween(a: TrackPoint, b: TrackPoint): number {
  const radiusKm = 6371;
  const dLat = toRadians(b.lat - a.lat);
  const dLon = toRadians(b.lon - a.lon);
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * radiusKm * Math.asin(Math.sqrt(h));
}

function toRadians(value: number): number {
  return (value * Math.PI) / 180;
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
