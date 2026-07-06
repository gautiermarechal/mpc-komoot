"use client";

import { divIcon, LatLngBoundsExpression, LeafletEvent, Marker as LeafletMarker } from "leaflet";
import { CircleMarker, MapContainer, Marker, Polyline, Popup, TileLayer, useMap, useMapEvents } from "react-leaflet";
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
  hoverPoint: TrackPoint | null;
  hoveredWaypointIndex: number | null;
  onMapClick: (point: TrackPoint) => void;
  onWaypointHover?: (index: number | null) => void;
  onWaypointMove: (index: number, point: TrackPoint) => void;
  onWaypointDelete: (index: number) => void;
  isLoading: boolean;
};

const fallbackCenter: [number, number] = [45.9237, 6.8694];

function waypointMarkerIcon(index: number, total: number, isHighlighted: boolean) {
  const label = index === 0 ? "A" : index === total - 1 ? "B" : String(index);
  const role = index === 0 ? "start" : index === total - 1 ? "finish" : "via";

  return divIcon({
    className: `waypoint-marker ${role}${isHighlighted ? " highlighted" : ""}`,
    html: `<span>${label}</span>`,
    iconSize: isHighlighted ? [34, 34] : [28, 28],
    iconAnchor: isHighlighted ? [17, 17] : [14, 14]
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
  hoverPoint,
  hoveredWaypointIndex,
  onMapClick,
  onWaypointHover,
  onWaypointMove,
  onWaypointDelete,
  isLoading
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
        <MapClickHandler enabled={points.length > 0} onMapClick={onMapClick} />
        {positions.length > 0 ? (
          <Polyline pathOptions={{ color: "#16784f", weight: 5, opacity: 0.88 }} positions={positions} />
        ) : null}
        {hoverPoint ? (
          <CircleMarker
            center={[hoverPoint.lat, hoverPoint.lon]}
            radius={7}
            pathOptions={{ color: "#ffffff", fillColor: "#0f5f3d", fillOpacity: 1, weight: 3 }}
          />
        ) : null}
        {waypoints.map((waypoint, index) => (
          <Marker
            draggable={!isLoading}
            eventHandlers={{
              dragend: (event: LeafletEvent) => {
                const marker = event.target as LeafletMarker;
                const position = marker.getLatLng();
                onWaypointMove(index, { lat: position.lat, lon: position.lng, ele: waypoint.ele });
              },
              mouseout: () => onWaypointHover?.(null),
              mouseover: () => onWaypointHover?.(index)
            }}
            icon={waypointMarkerIcon(index, waypoints.length, hoveredWaypointIndex === index)}
            key={`${waypoint.name}-${waypoint.lat}-${waypoint.lon}-${index}`}
            position={[waypoint.lat, waypoint.lon]}
            zIndexOffset={hoveredWaypointIndex === index ? 1200 : 800}
          >
            <Popup>
              <strong>{waypoint.name}</strong>
              <br />
              {waypoint.lat.toFixed(5)}, {waypoint.lon.toFixed(5)}
              <br />
              <button
                className="map-popup-button"
                type="button"
                onClick={() => onWaypointDelete(index)}
                disabled={isLoading || waypoints.length <= 2}
              >
                Delete waypoint
              </button>
            </Popup>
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

    map.fitBounds(positions as LatLngBoundsExpression, { padding: [36, 36] });
  }, [map, positions]);

  return null;
}
