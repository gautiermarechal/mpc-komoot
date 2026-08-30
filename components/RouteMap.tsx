"use client";

import {
  divIcon,
  type LatLngBoundsExpression,
  type LeafletEvent,
  type Marker as LeafletMarker
} from "leaflet";
import { useEffect, useMemo } from "react";
import {
  CircleMarker,
  MapContainer,
  Marker,
  Polyline,
  Popup,
  TileLayer,
  useMap,
  useMapEvents
} from "react-leaflet";
import type { Activity, TrackPoint, Waypoint } from "../src/core/types";

type RouteMapProps = {
  points: TrackPoint[];
  waypoints: Waypoint[];
  activity: Activity;
  hoverPoint: TrackPoint | null;
  hoveredWaypointIndex: number | null;
  isLoading: boolean;
  onMapClick: (point: TrackPoint) => void;
  onWaypointMove: (index: number, point: TrackPoint) => void;
  onWaypointDelete: (index: number) => void;
  onWaypointHover: (index: number | null) => void;
};

const fallbackCenter: [number, number] = [45.9237, 6.8694];

const MAPBOX_TOKEN = process.env.NEXT_PUBLIC_MAPBOX_TOKEN;
// "outdoors" is Mapbox's trail-and-terrain style — the natural fit for a
// hiking/running app. Falls back to the free OpenTopoMap tiles used before
// when no token is configured, so the map still works without one.
const tileLayer = MAPBOX_TOKEN
  ? {
      url: `https://api.mapbox.com/styles/v1/mapbox/outdoors-v12/tiles/{z}/{x}/{y}@2x?access_token=${MAPBOX_TOKEN}`,
      attribution:
        '&copy; <a href="https://www.mapbox.com/about/maps/">Mapbox</a> &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      maxZoom: 19
    }
  : {
      url: "https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png",
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>, SRTM | &copy; <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA)',
      maxZoom: 17
    };

function markerIcon(index: number, total: number, highlighted: boolean) {
  const label = index === 0 ? "A" : index === total - 1 ? "B" : String(index);
  const role = index === 0 ? "start" : index === total - 1 ? "finish" : "via";
  return divIcon({
    className: `waypoint-marker ${role}${highlighted ? " highlighted" : ""}`,
    html: `<span>${label}</span>`,
    iconSize: highlighted ? [34, 34] : [28, 28],
    iconAnchor: highlighted ? [17, 17] : [14, 14]
  });
}

export default function RouteMap({
  points,
  waypoints,
  activity,
  hoverPoint,
  hoveredWaypointIndex,
  isLoading,
  onMapClick,
  onWaypointMove,
  onWaypointDelete,
  onWaypointHover
}: RouteMapProps) {
  const positions = useMemo(
    () => points.map((point) => [point.lat, point.lon] as [number, number]),
    [points]
  );
  const routeColor = activity === "running" ? "#f59e0b" : "#10b981";

  return (
    <MapContainer
      center={positions[0] ?? fallbackCenter}
      zoom={13}
      className="h-full w-full"
      scrollWheelZoom
    >
      <TileLayer
        attribution={tileLayer.attribution}
        url={tileLayer.url}
        maxZoom={tileLayer.maxZoom}
      />
      <FitRoute positions={positions} />
      <MapClickHandler enabled={positions.length > 0 && !isLoading} onMapClick={onMapClick} />
      {positions.length > 0 ? (
        <Polyline
          pathOptions={{ color: routeColor, weight: 5, opacity: 0.9 }}
          positions={positions}
        />
      ) : null}
      {hoverPoint ? (
        <CircleMarker
          center={[hoverPoint.lat, hoverPoint.lon]}
          radius={7}
          pathOptions={{ color: "#ffffff", fillColor: routeColor, fillOpacity: 1, weight: 3 }}
        />
      ) : null}
      {waypoints.map((waypoint, index) => (
        <Marker
          key={index}
          position={[waypoint.lat, waypoint.lon]}
          draggable={!isLoading}
          icon={markerIcon(index, waypoints.length, hoveredWaypointIndex === index)}
          zIndexOffset={hoveredWaypointIndex === index ? 1200 : 800}
          eventHandlers={{
            dragend: (event: LeafletEvent) => {
              const marker = event.target as LeafletMarker;
              const position = marker.getLatLng();
              onWaypointMove(index, { lat: position.lat, lon: position.lng, ele: waypoint.ele });
            },
            mouseover: () => onWaypointHover(index),
            mouseout: () => onWaypointHover(null)
          }}
        >
          <Popup>
            <strong>{waypoint.name}</strong>
            <br />
            {waypoint.lat.toFixed(5)}, {waypoint.lon.toFixed(5)}
            <br />
            <button
              className="map-popup-button"
              type="button"
              disabled={isLoading || waypoints.length <= 2}
              onClick={() => onWaypointDelete(index)}
            >
              Delete waypoint
            </button>
          </Popup>
        </Marker>
      ))}
    </MapContainer>
  );
}

function MapClickHandler({
  enabled,
  onMapClick
}: {
  enabled: boolean;
  onMapClick: (point: TrackPoint) => void;
}) {
  useMapEvents({
    click(event) {
      if (!enabled) return;
      onMapClick({ lat: event.latlng.lat, lon: event.latlng.lng });
    }
  });
  return null;
}

function FitRoute({ positions }: { positions: [number, number][] }) {
  const map = useMap();

  useEffect(() => {
    if (positions.length === 0) return;
    if (positions.length === 1) {
      map.setView(positions[0], 13);
      return;
    }
    map.fitBounds(positions as LatLngBoundsExpression, { padding: [40, 40] });
  }, [map, positions]);

  return null;
}
