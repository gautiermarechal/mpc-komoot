"use client";

import { divIcon, LatLngBoundsExpression } from "leaflet";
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
};

const fallbackCenter: [number, number] = [45.9237, 6.8694];
const waypointIcon = divIcon({
  className: "waypoint-marker",
  html: "",
  iconSize: [18, 18],
  iconAnchor: [9, 9]
});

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

export default function RouteMap({ points, waypoints, nearbyPlaces, isLoading }: RouteMapProps) {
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
            icon={waypointIcon}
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
