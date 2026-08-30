import { randomUUID } from "node:crypto";
import process from "node:process";
import { elevationGainM, elevationLossM } from "./geo";
import { resolveLocation } from "./geocode";
import { renderGpx } from "./gpx";
import { interpretPrompt } from "./interpret";
import { planMultiDayItinerary } from "./multiday";
import {
  LOOP_ROTATIONS_DEGREES,
  RoutingError,
  buildLoopWaypoints,
  fetchRoute
} from "./routing";
import type {
  Activity,
  Coordinate,
  ItineraryIntent,
  RoutedLeg,
  SavedItinerary,
  TrackPoint,
  Waypoint
} from "./types";

export async function generateItinerary(options: {
  prompt: string;
  activity?: Activity;
  env?: NodeJS.ProcessEnv;
}): Promise<SavedItinerary> {
  const env = options.env ?? process.env;
  requireOrsKey(env, "generate routes");

  const intent = await interpretPrompt(options.prompt, env);
  if (options.activity) intent.activity = options.activity;

  if (intent.mode === "multi_day") {
    return planMultiDayItinerary(intent, env);
  }
  return planSingleDay(intent, env);
}

export async function rebuildItinerary(options: {
  name: string;
  activity: Activity;
  waypoints: Waypoint[];
  prompt?: string;
  env?: NodeJS.ProcessEnv;
}): Promise<SavedItinerary> {
  const env = options.env ?? process.env;
  const apiKey = requireOrsKey(env, "reroute");
  if (options.waypoints.length < 2) {
    throw new Error("At least two waypoints are needed to rebuild a route.");
  }

  const leg = await fetchRoute(options.waypoints, options.activity, apiKey);
  const warnings: string[] = [];
  if (leg.usedRadiusMeters) {
    warnings.push(
      `Needed an expanded ${leg.usedRadiusMeters} m snapping radius to reach a routable path.`
    );
  }

  return finalizeItinerary({
    name: options.name,
    activity: options.activity,
    prompt: options.prompt,
    points: leg.points,
    waypoints: options.waypoints,
    source: "openrouteservice (edited)",
    warnings,
    leg
  });
}

async function planSingleDay(
  intent: ItineraryIntent,
  env: NodeJS.ProcessEnv
): Promise<SavedItinerary> {
  const apiKey = requireOrsKey(env, "generate routes");

  const startText = intent.start ?? intent.region;
  if (!startText) {
    throw new Error(
      "I need a start location. Mention a place ('from Chamonix') or coordinates ('45.92,6.87')."
    );
  }

  const warnings: string[] = [];
  const start = await resolveLocation(startText, apiKey, warnings);

  const viaTexts = [
    ...(intent.viaPoints ?? []),
    ...(intent.mustVisit ? [intent.mustVisit] : [])
  ];
  const via: Coordinate[] = [];
  for (const text of viaTexts) {
    via.push(await resolveLocation(text, apiKey, warnings));
  }
  const end = intent.end ? await resolveLocation(intent.end, apiKey, warnings) : undefined;

  const loop = intent.loop || !end;
  const targetDistanceKm =
    intent.distanceKm ?? (intent.activity === "running" ? 8 : 12);
  const generatedLoop = loop && via.length === 0;

  let coords: Coordinate[];
  let leg: RoutedLeg;

  if (generatedLoop) {
    ({ coords, leg } = await routeGeneratedLoop(
      start,
      targetDistanceKm,
      intent.activity,
      apiKey,
      warnings
    ));
  } else {
    coords = loop ? [start, ...via, start] : [start, ...via, end ?? start];
    leg = await fetchRoute(coords, intent.activity, apiKey);
  }
  if (leg.usedRadiusMeters) {
    warnings.push(
      `Needed an expanded ${leg.usedRadiusMeters} m snapping radius to reach a routable path.`
    );
  }
  if (loop && intent.distanceKm !== undefined) {
    const deviation = Math.abs(leg.distanceKm - intent.distanceKm) / intent.distanceKm;
    if (deviation > 0.4) {
      warnings.push(
        `The routed loop is ${leg.distanceKm.toFixed(1)} km against the requested ${intent.distanceKm} km — trail networks rarely match the geometric target. Edit waypoints or regenerate to adjust.`
      );
    }
  }

  const waypoints: Waypoint[] = coords.map((coordinate, index) => ({
    ...coordinate,
    name:
      index === 0 ? "Start" : index === coords.length - 1 ? "Finish" : `Via ${index}`
  }));

  return finalizeItinerary({
    name: nameFromIntent(intent),
    activity: intent.activity,
    prompt: intent.request,
    points: leg.points,
    waypoints,
    source: "openrouteservice",
    warnings,
    leg
  });
}

function nameFromIntent(intent: ItineraryIntent): string {
  const parts: string[] = [intent.activity === "running" ? "Run" : "Hike"];
  if (intent.distanceKm) parts.push(`${intent.distanceKm} km`);
  if (intent.loop) parts.push("loop");
  const anchor = intent.start ?? intent.region;
  if (anchor) parts.push(`from ${anchor}`);
  if (intent.end && !intent.loop) parts.push(`to ${intent.end}`);
  return parts.join(" ");
}

function finalizeItinerary(options: {
  name: string;
  activity: Activity;
  prompt?: string;
  points: TrackPoint[];
  waypoints: Waypoint[];
  source: string;
  warnings: string[];
  leg: RoutedLeg;
}): SavedItinerary {
  const now = new Date().toISOString();
  const stats = {
    distanceKm: options.leg.distanceKm,
    elevationGainM: options.leg.ascentM ?? elevationGainM(options.points),
    elevationLossM: options.leg.descentM ?? elevationLossM(options.points),
    source: options.source
  };
  const gpx = renderGpx({
    name: options.name,
    activity: options.activity,
    description: options.prompt,
    waypoints: options.waypoints,
    tracks: [{ name: options.name, points: options.points }]
  });

  return {
    id: randomUUID(),
    name: options.name,
    activity: options.activity,
    prompt: options.prompt,
    points: options.points,
    waypoints: options.waypoints,
    stats,
    warnings: options.warnings,
    createdAt: now,
    updatedAt: now,
    gpx
  };
}

function requireOrsKey(env: NodeJS.ProcessEnv, action: string): string {
  const apiKey = env.OPENROUTESERVICE_API_KEY;
  if (!apiKey) {
    throw new Error(
      `OPENROUTESERVICE_API_KEY is required to ${action}. Get a free key at openrouteservice.org.`
    );
  }
  return apiKey;
}

/**
 * A generated loop's intermediate points are ours to choose, so when ORS cannot
 * snap one to a path — common in high-alpine terrain, where a bearing can land
 * on a glacier or a cliff — rotate the whole triangle and try again rather than
 * failing the request. Only 404s are retried: a 401/403/429 is about the key or
 * the quota and no amount of rotating will help.
 */
async function routeGeneratedLoop(
  start: Coordinate,
  targetDistanceKm: number,
  activity: Activity,
  apiKey: string,
  warnings: string[]
): Promise<{ coords: Coordinate[]; leg: RoutedLeg }> {
  let lastError: unknown;

  for (const rotation of LOOP_ROTATIONS_DEGREES) {
    const coords = buildLoopWaypoints(start, targetDistanceKm, rotation);
    try {
      const leg = await fetchRoute(coords, activity, apiKey);
      if (rotation !== 0) {
        warnings.push(
          `Rotated the loop by ${rotation}° because the first shape had a point with no routable path nearby.`
        );
      }
      return { coords, leg };
    } catch (error) {
      if (!(error instanceof RoutingError) || error.status !== 404) throw error;
      lastError = error;
    }
  }

  throw lastError;
}
