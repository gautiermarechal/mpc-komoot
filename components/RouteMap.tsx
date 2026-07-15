"use client";

import { divIcon, LatLngBoundsExpression, LeafletEvent, Marker as LeafletMarker } from "leaflet";
import { CircleMarker, MapContainer, Marker, Polyline, Popup, TileLayer, useMap } from "react-leaflet";
import { useEffect, useMemo } from "react";

type TrackPoint = {
  lat: number;
  lon: number;
  ele?: number;
};

type Waypoint = TrackPoint & {
  name: string;
};

type NearbyPlace = {
  id: string;
  name: string;
  type: "refuge" | "camping";
  lat: number;
  lon: number;
  tags: Record<string, string>;
};

type RouteMapProps = {
  points: TrackPoint[];
  waypoints: Waypoint[];
  nearbyPlaces: NearbyPlace[];
  isLoading: boolean;
  hoveredWaypointIndex: number | null;
  onWaypointHover?: (index: number | null) => void;
  onWaypointMove?: (index: number, point: TrackPoint) => void;
};

const fallbackCenter: [number, number] = [45.9237, 6.8694];

function waypointIcon(isHighlighted: boolean) {
  return divIcon({
    className: `waypoint-marker${isHighlighted ? " is-highlighted" : ""}`,
    html: "",
    iconSize: isHighlighted ? [24, 24] : [18, 18],
    iconAnchor: isHighlighted ? [12, 12] : [9, 9]
  });
}

const refugeIcon = divIcon({
  className: "place-marker refuge",
  html: "",
  iconSize: [16, 16],
  iconAnchor: [8, 8]
});

const campingIcon = divIcon({
  className: "place-marker camping",
  html: "",
  iconSize: [16, 16],
  iconAnchor: [8, 8]
});

export default function RouteMap({
  points,
  waypoints,
  nearbyPlaces,
  isLoading,
  hoveredWaypointIndex,
  onWaypointHover,
  onWaypointMove
}: RouteMapProps) {
  const positions = useMemo(() => points.map((point) => [point.lat, point.lon] as [number, number]), [points]);

  return (
    <div className="route-map">
      <MapContainer center={positions[0] ?? fallbackCenter} zoom={13} className="route-map" scrollWheelZoom>
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />
        <FitRoute positions={positions} />
        {positions.length > 0 ? (
          <Polyline pathOptions={{ color: "#16784f", weight: 5, opacity: 0.88 }} positions={positions} />
        ) : null}
        {waypoints.map((waypoint, index) => (
          <Marker
            draggable={Boolean(onWaypointMove)}
            eventHandlers={{
              dragend: (event: LeafletEvent) => {
                const marker = event.target as LeafletMarker;
                const position = marker.getLatLng();
                onWaypointMove?.(index, { lat: position.lat, lon: position.lng, ele: waypoint.ele });
              },
              mouseout: () => onWaypointHover?.(null),
              mouseover: () => onWaypointHover?.(index)
            }}
            icon={waypointIcon(hoveredWaypointIndex === index)}
            key={`${waypoint.name}-${waypoint.lat}-${waypoint.lon}-${index}`}
            position={[waypoint.lat, waypoint.lon]}
          >
            <Popup>{waypoint.name}</Popup>
          </Marker>
        ))}
        {nearbyPlaces.map((place) => (
          <Marker
            icon={place.type === "refuge" ? refugeIcon : campingIcon}
            key={place.id}
            position={[place.lat, place.lon]}
          >
            <Popup>
              <strong>{place.name}</strong>
              <br />
              {place.type === "refuge" ? "Refuge or shelter" : "Camping candidate"}
            </Popup>
          </Marker>
        ))}
        {positions.length === 0 ? <CircleMarker center={fallbackCenter} radius={7} pathOptions={{ color: "#16784f" }} /> : null}
      </MapContainer>
      <div className="map-overlay">
        {isLoading
          ? "Creating the GPX and preparing the route preview."
          : positions.length > 0
            ? `${positions.length} track points and ${nearbyPlaces.length} outdoor places rendered.`
            : "Enter a hiking prompt with a start location to preview the GPX route."}
      </div>
      <ElevationGraph points={points} />
    </div>
  );
}

function ElevationGraph({ points }: { points: TrackPoint[] }) {
  const samples = useMemo(() => {
    const elevated = points.filter((point) => typeof point.ele === "number") as Array<TrackPoint & { ele: number }>;
    if (elevated.length < 2) return [];

    const min = Math.min(...elevated.map((point) => point.ele));
    const max = Math.max(...elevated.map((point) => point.ele));
    const range = Math.max(1, max - min);

    return elevated.map((point, index) => {
      const x = elevated.length === 1 ? 0 : (index / (elevated.length - 1)) * 100;
      const y = 100 - ((point.ele - min) / range) * 82 - 9;
      return { x, y, ele: point.ele };
    });
  }, [points]);

  if (samples.length < 2) return null;

  const line = samples.map((point) => `${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(" ");
  const area = `0,100 ${line} 100,100`;
  const minEle = Math.min(...samples.map((point) => point.ele));
  const maxEle = Math.max(...samples.map((point) => point.ele));

  return (
    <div className="elevation-overlay" aria-label="Elevation profile">
      <div className="elevation-meta">
        <span>Elevation</span>
        <strong>
          {Math.round(minEle)}-{Math.round(maxEle)} m
        </strong>
      </div>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <polygon points={area} />
        <polyline points={line} />
      </svg>
    </div>
  );
}

function FitRoute({ positions }: { positions: [number, number][] }) {
  const map = useMap();

  useEffect(() => {
    if (positions.length === 0) return;

    if (positions.length === 1) {
      map.setView(positions[0], 13);
      return;
    }

    map.fitBounds(positions as LatLngBoundsExpression, { padding: [36, 36] });
  }, [map, positions]);

  return null;
}
