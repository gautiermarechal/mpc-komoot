import type { Coordinate, TrackPoint } from "./types";

const EARTH_RADIUS_KM = 6371;

export function haversineKm(a: Coordinate, b: Coordinate): number {
  const dLat = toRadians(b.lat - a.lat);
  const dLon = toRadians(b.lon - a.lon);
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(h));
}

export function polylineDistanceKm(points: Coordinate[]): number {
  let distance = 0;
  for (let index = 1; index < points.length; index += 1) {
    distance += haversineKm(points[index - 1], points[index]);
  }
  return distance;
}

export function elevationGainM(points: TrackPoint[]): number | undefined {
  return sumElevationDeltas(points, (previous, current) => current - previous);
}

export function elevationLossM(points: TrackPoint[]): number | undefined {
  return sumElevationDeltas(points, (previous, current) => previous - current);
}

function sumElevationDeltas(
  points: TrackPoint[],
  delta: (previous: number, current: number) => number
): number | undefined {
  const elevations = points
    .map((point) => point.ele)
    .filter((ele): ele is number => typeof ele === "number");
  if (elevations.length < 2) return undefined;
  let total = 0;
  for (let index = 1; index < elevations.length; index += 1) {
    total += Math.max(0, delta(elevations[index - 1], elevations[index]));
  }
  return total;
}

export function parseCoordinate(text: string): Coordinate | undefined {
  const match = text.trim().match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  if (!match) return undefined;
  const lat = Number(match[1]);
  const lon = Number(match[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return undefined;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return undefined;
  return { lat, lon };
}

export function destinationPoint(
  start: Coordinate,
  distanceKm: number,
  bearingDegrees: number
): Coordinate {
  const bearing = toRadians(bearingDegrees);
  const lat1 = toRadians(start.lat);
  const lon1 = toRadians(start.lon);
  const angularDistance = distanceKm / EARTH_RADIUS_KM;

  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(angularDistance) +
      Math.cos(lat1) * Math.sin(angularDistance) * Math.cos(bearing)
  );
  const lon2 =
    lon1 +
    Math.atan2(
      Math.sin(bearing) * Math.sin(angularDistance) * Math.cos(lat1),
      Math.cos(angularDistance) - Math.sin(lat1) * Math.sin(lat2)
    );

  return { lat: toDegrees(lat2), lon: normalizeLongitude(toDegrees(lon2)) };
}

export function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "itinerary"
  );
}

function toRadians(value: number): number {
  return (value * Math.PI) / 180;
}

function toDegrees(value: number): number {
  return (value * 180) / Math.PI;
}

function normalizeLongitude(value: number): number {
  return ((((value + 180) % 360) + 360) % 360) - 180;
}
