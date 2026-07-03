"use client";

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
};

const defaultPrompt = "Create an 8 km loop hike from 45.9237,6.8694 with viewpoints";

export default function Home() {
  const [prompt, setPrompt] = useState(defaultPrompt);
  const [result, setResult] = useState<ItineraryResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const summary = useMemo(() => {
    if (!result) return null;
    return result.message
      .split("\n")
      .filter((line) => line && !line.startsWith("Created GPX:") && !/^Distance:|^Ascent:|^Descent:|^Source:/i.test(line));
  }, [result]);

  async function submitPrompt(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsLoading(true);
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
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create that itinerary.");
    } finally {
      setIsLoading(false);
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
            {isLoading ? "Creating GPX..." : "Create GPX"}
          </button>
        </form>

        {error ? <div className="status error">{error}</div> : null}

        <div className="result-block" aria-live="polite">
          {isLoading ? (
            <div className="loading-card">
              <div className="spinner" aria-hidden="true" />
              <span>Routing the hike and writing the GPX file</span>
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
        />
      </section>
    </main>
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
