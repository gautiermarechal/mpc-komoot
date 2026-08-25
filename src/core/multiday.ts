import { randomUUID } from "node:crypto";
import { elevationGainM, elevationLossM, haversineKm } from "./geo";
import { resolveLocation } from "./geocode";
import { renderGpx, type GpxTrack } from "./gpx";
import { findOutdoorPlacesNear } from "./overpass";
import { fetchRoute } from "./routing";
import type {
  DaySummary,
  ItineraryIntent,
  OutdoorPlace,
  RoutedLeg,
  SavedItinerary,
  TrackPoint,
  Waypoint
} from "./types";

type DayPlan = {
  day: number;
  from: OutdoorPlace;
  to: OutdoorPlace;
  leg: RoutedLeg;
};

const TARGET_DAY_DISTANCE_KM = 14;

export async function planMultiDayItinerary(
  intent: ItineraryIntent,
  env: NodeJS.ProcessEnv
): Promise<SavedItinerary> {
  const apiKey = env.OPENROUTESERVICE_API_KEY;
  if (!apiKey) {
    throw new Error(
      "OPENROUTESERVICE_API_KEY is required for multi-day planning. Get a free key at openrouteservice.org."
    );
  }

  const region = intent.region ?? intent.start;
  if (!region) {
    throw new Error(
      "I need a region for a multi-day plan. Try '3 days 2 nights in Mercantour with refuges'."
    );
  }

  const days = intent.days ?? (intent.nights !== undefined ? intent.nights + 1 : 3);
  if (days > 7) {
    throw new Error(
      `Multi-day plans are capped at 7 days (got ${days}). Ask for a shorter trip or split it into stages.`
    );
  }
  const lodging = intent.lodging ?? "either";
  const warnings: string[] = [];
  if (intent.activity === "running") {
    warnings.push("Multi-day plans use the hiking profile between refuges.");
  }

  const center = await resolveLocation(region, apiKey, warnings);
  const mustVisitPlace = intent.mustVisit
    ? await geocodeAsPlace(intent.mustVisit, apiKey, warnings)
    : undefined;

  const candidates = mergePlaces(
    await findOutdoorPlacesNear(mustVisitPlace ?? center, lodging),
    mustVisitPlace ? [mustVisitPlace] : []
  );
  if (candidates.length < days + 1) {
    throw new Error(
      `Only found ${candidates.length} refuge/camping anchors near '${region}', but ${days + 1} are needed for ${days} days.`
    );
  }

  const dayPlans =
    intent.loop && mustVisitPlace && days === 2
      ? await planTwoDayLoopViaPlace(candidates, mustVisitPlace, apiKey, warnings)
      : await selectAndRouteDayPlans(candidates, days, apiKey, warnings, mustVisitPlace);

  const anchors = [dayPlans[0].from, ...dayPlans.map((plan) => plan.to)];
  const waypoints: Waypoint[] = anchors.map((anchor, index) => ({
    lat: anchor.lat,
    lon: anchor.lon,
    name:
      index === 0
        ? `Start: ${anchor.name}`
        : index === anchors.length - 1
          ? `Finish: ${anchor.name}`
          : `Night ${index}: ${anchor.name}`
  }));

  const daySummaries: DaySummary[] = dayPlans.map((plan) => ({
    day: plan.day,
    fromName: plan.from.name,
    toName: plan.to.name,
    distanceKm: plan.leg.distanceKm,
    elevationGainM: plan.leg.ascentM ?? elevationGainM(plan.leg.points),
    elevationLossM: plan.leg.descentM ?? elevationLossM(plan.leg.points)
  }));

  warnings.push(
    "Multi-day planning uses OpenStreetMap refuge/camping candidates and heuristic scoring. Verify reservations, legality, weather, snow, and local park rules before hiking."
  );
  if (daySummaries.some((day) => day.distanceKm > 20 || (day.elevationGainM ?? 0) > 1800)) {
    warnings.push(
      "This itinerary includes at least one strenuous day. Refine the prompt if you want easier stages."
    );
  }

  const points: TrackPoint[] = dayPlans.flatMap((plan) => plan.leg.points);
  const tracks: GpxTrack[] = dayPlans.map((plan) => ({
    name: `Day ${plan.day}: ${plan.from.name} to ${plan.to.name}`,
    points: plan.leg.points
  }));
  const name = `${days} day hike in ${region}`;
  const now = new Date().toISOString();

  return {
    id: randomUUID(),
    name,
    activity: "hiking",
    prompt: intent.request,
    points,
    waypoints,
    stats: {
      distanceKm: daySummaries.reduce((sum, day) => sum + day.distanceKm, 0),
      elevationGainM: sumDefined(daySummaries.map((day) => day.elevationGainM)),
      elevationLossM: sumDefined(daySummaries.map((day) => day.elevationLossM)),
      source: "openrouteservice"
    },
    days: daySummaries,
    warnings,
    createdAt: now,
    updatedAt: now,
    gpx: renderGpx({
      name,
      activity: "hiking",
      description: intent.request,
      waypoints,
      tracks
    })
  };
}

async function selectAndRouteDayPlans(
  places: OutdoorPlace[],
  days: number,
  apiKey: string,
  warnings: string[],
  preferredPlace?: OutdoorPlace
): Promise<DayPlan[]> {
  const start = preferredPlace ?? places[0];
  const failedStates = new Set<string>();

  const search = async (
    current: OutdoorPlace,
    unused: OutdoorPlace[],
    day: number,
    planned: DayPlan[]
  ): Promise<DayPlan[] | undefined> => {
    if (day > days) return planned;

    const stateKey = `${day}:${current.id}:${unused.map((p) => p.id).sort().join("|")}`;
    if (failedStates.has(stateKey)) return undefined;

    const chain = [start, ...planned.map((plan) => plan.to)];
    const candidates = [...unused]
      .sort(
        (a, b) =>
          scoreNextAnchor(current, a, chain, TARGET_DAY_DISTANCE_KM) -
          scoreNextAnchor(current, b, chain, TARGET_DAY_DISTANCE_KM)
      )
      .slice(0, 14);

    const routed: Array<{ candidate: OutdoorPlace; leg: RoutedLeg }> = [];
    for (const candidate of candidates) {
      try {
        routed.push({ candidate, leg: await fetchRoute([current, candidate], "hiking", apiKey) });
      } catch {
        // Some OSM anchors cannot be snapped to the trail graph; skip them.
      }
    }
    routed.sort(
      (a, b) =>
        scoreRoutedDay(a.leg.distanceKm, a.leg.ascentM, TARGET_DAY_DISTANCE_KM) -
        scoreRoutedDay(b.leg.distanceKm, b.leg.ascentM, TARGET_DAY_DISTANCE_KM)
    );

    for (const option of routed.slice(0, 8)) {
      const plan: DayPlan = { day, from: current, to: option.candidate, leg: option.leg };
      const result = await search(
        option.candidate,
        unused.filter((p) => p.id !== option.candidate.id),
        day + 1,
        [...planned, plan]
      );
      if (result) {
        if (option.leg.usedRadiusMeters) {
          warnings.push(`Day ${day} needed an expanded ${option.leg.usedRadiusMeters} m snapping radius.`);
        }
        return result;
      }
    }

    failedStates.add(stateKey);
    return undefined;
  };

  const result = await search(start, places.filter((p) => p.id !== start.id), 1, []);
  if (!result) {
    throw new Error(`Could not find a routable ${days}-day chain from the available anchors.`);
  }
  return result;
}

async function planTwoDayLoopViaPlace(
  places: OutdoorPlace[],
  mustVisit: OutdoorPlace,
  apiKey: string,
  warnings: string[]
): Promise<DayPlan[]> {
  const starts = places
    .filter((p) => p.id !== mustVisit.id)
    .sort(
      (a, b) =>
        Math.abs(haversineKm(a, mustVisit) - 9) - Math.abs(haversineKm(b, mustVisit) - 9)
    )
    .slice(0, 12);

  const options: Array<{ start: OutdoorPlace; outbound: RoutedLeg; inbound: RoutedLeg }> = [];
  for (const start of starts) {
    try {
      options.push({
        start,
        outbound: await fetchRoute([start, mustVisit], "hiking", apiKey),
        inbound: await fetchRoute([mustVisit, start], "hiking", apiKey)
      });
    } catch {
      // Try the next nearby anchor.
    }
  }
  if (options.length === 0) {
    throw new Error(`Could not build a routable 2-day loop through ${mustVisit.name}.`);
  }

  options.sort(
    (a, b) =>
      scoreRoutedDay(a.outbound.distanceKm, a.outbound.ascentM, 12) +
      scoreRoutedDay(a.inbound.distanceKm, a.inbound.ascentM, 12) -
      (scoreRoutedDay(b.outbound.distanceKm, b.outbound.ascentM, 12) +
        scoreRoutedDay(b.inbound.distanceKm, b.inbound.ascentM, 12))
  );

  const best = options[0];
  for (const [day, leg] of [best.outbound, best.inbound].entries()) {
    if (leg.usedRadiusMeters) {
      warnings.push(`Day ${day + 1} needed an expanded ${leg.usedRadiusMeters} m snapping radius.`);
    }
  }

  return [
    { day: 1, from: best.start, to: mustVisit, leg: best.outbound },
    { day: 2, from: mustVisit, to: best.start, leg: best.inbound }
  ];
}

export function scoreRoutedDay(
  distanceKm: number,
  ascentM: number | undefined,
  targetDayDistanceKm: number
): number {
  const tooShortPenalty = distanceKm < 6 ? 30 : 0;
  const tooLongPenalty = distanceKm > 18 ? (distanceKm - 18) * 8 : 0;
  const ascentPenalty =
    ascentM !== undefined && ascentM > 1200 ? (ascentM - 1200) / 45 : 0;
  return (
    Math.abs(distanceKm - targetDayDistanceKm) + tooShortPenalty + tooLongPenalty + ascentPenalty
  );
}

export function scoreNextAnchor(
  current: OutdoorPlace,
  candidate: OutdoorPlace,
  chain: OutdoorPlace[],
  targetDayDistanceKm: number
): number {
  const distance = haversineKm(current, candidate);
  const tooClosePenalty = distance < 3 ? 50 : 0;
  const tooFarPenalty = distance > 18 ? 20 : 0;
  const repeatDirectionPenalty =
    chain.length >= 2
      ? Math.max(0, 4 - haversineKm(chain[chain.length - 2], candidate)) * 5
      : 0;
  const refugeBonus = candidate.type === "refuge" ? -2 : 0;
  return (
    Math.abs(distance - targetDayDistanceKm) +
    tooClosePenalty +
    tooFarPenalty +
    repeatDirectionPenalty +
    refugeBonus
  );
}

async function geocodeAsPlace(
  text: string,
  apiKey: string,
  warnings: string[]
): Promise<OutdoorPlace> {
  const coordinate = await resolveLocation(text, apiKey, warnings);
  return {
    id: `geocoded:${text.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
    name: text,
    type: /\b(camp|bivouac|tent|tente)\b/i.test(text) ? "camping" : "refuge",
    lat: coordinate.lat,
    lon: coordinate.lon,
    tags: { name: text, source: "geocoded" }
  };
}

function mergePlaces(primary: OutdoorPlace[], extras: OutdoorPlace[]): OutdoorPlace[] {
  const byId = new Map<string, OutdoorPlace>();
  for (const place of [...extras, ...primary]) byId.set(place.id, place);
  return [...byId.values()];
}

function sumDefined(values: Array<number | undefined>): number | undefined {
  const defined = values.filter((value): value is number => value !== undefined);
  if (defined.length === 0) return undefined;
  return defined.reduce((sum, value) => sum + value, 0);
}
