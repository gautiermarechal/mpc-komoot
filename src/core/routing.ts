import { destinationPoint, polylineDistanceKm } from "./geo";
import type { Activity, Coordinate, RoutedLeg } from "./types";

const SNAPPING_RADII: Array<number | undefined> = [undefined, 1000, 2500, 5000];

/** Carries the HTTP status so callers can tell a bad waypoint from a bad key. */
export class RoutingError extends Error {
  constructor(
    message: string,
    readonly status?: number
  ) {
    super(message);
    this.name = "RoutingError";
  }
}

export function orsProfile(activity: Activity): "foot-hiking" | "foot-walking" {
  return activity === "running" ? "foot-walking" : "foot-hiking";
}

export async function fetchRoute(
  waypoints: Coordinate[],
  activity: Activity,
  apiKey: string
): Promise<RoutedLeg> {
  const endpoint = `https://api.openrouteservice.org/v2/directions/${orsProfile(activity)}/geojson`;
  let lastError: string | undefined;
  let lastStatus: number | undefined;

  for (const radiusMeters of SNAPPING_RADII) {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: apiKey,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        coordinates: waypoints.map((point) => [point.lon, point.lat]),
        elevation: true,
        instructions: false,
        ...(radiusMeters ? { radiuses: waypoints.map(() => radiusMeters) } : {})
      })
    });

    if (!response.ok) {
      lastError = `routing HTTP ${response.status}: ${await response.text()}`;
      lastStatus = response.status;
      if ([401, 403, 429].includes(response.status)) break;
      continue;
    }

    const data = (await response.json()) as {
      features?: Array<{
        geometry?: { coordinates?: Array<[number, number, number?]> };
        properties?: {
          summary?: { distance?: number; ascent?: number; descent?: number };
        };
      }>;
    };
    const feature = data.features?.[0];
    const coordinates = feature?.geometry?.coordinates;
    if (!feature || !coordinates?.length) {
      lastError = "routing response did not include coordinates";
      continue;
    }

    return {
      points: coordinates.map(([lon, lat, ele]) => ({ lon, lat, ele })),
      distanceKm:
        (feature.properties?.summary?.distance ??
          polylineDistanceKm(coordinates.map(([lon, lat]) => ({ lon, lat }))) * 1000) /
        1000,
      ascentM: feature.properties?.summary?.ascent,
      descentM: feature.properties?.summary?.descent,
      usedRadiusMeters: radiusMeters
    };
  }

  throw new RoutingError(lastError ?? "routing failed", lastStatus);
}

/**
 * The three intermediate points are a geometric guess, not a user choice, so the
 * whole triangle can be rotated about the start to dodge terrain that has no
 * routable path — a different rotation is an equally valid loop.
 */
export function buildLoopWaypoints(
  start: Coordinate,
  targetDistanceKm: number,
  rotationDegrees = 0,
  radiusScale = 1
): Coordinate[] {
  // 4.8 is the straight-line perimeter of the start-plus-three-bearings shape
  // in units of the radius. Real trails wind, so the caller rescales from the
  // distance actually routed rather than trusting the geometry.
  const radiusKm = Math.max(0.2, (targetDistanceKm / 4.8) * radiusScale);
  const bearings = [45, 135, 225];
  return [
    start,
    ...bearings.map((bearing) =>
      destinationPoint(start, radiusKm, bearing + rotationDegrees)
    ),
    start
  ];
}

/** Rotations tried, in order, when a generated loop point is unroutable. */
export const LOOP_ROTATIONS_DEGREES = [0, 40, 80, 20, 60, 100];
