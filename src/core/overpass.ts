import { haversineKm } from "./geo";
import type { Coordinate, OutdoorPlace, TrackPoint } from "./types";

export async function findOutdoorPlacesNear(
  center: Coordinate,
  lodging: "refuge" | "camping" | "either"
): Promise<OutdoorPlace[]> {
  const bbox = `${center.lat - 0.28},${center.lon - 0.28},${center.lat + 0.28},${center.lon + 0.28}`;
  const places = await runOverpassQuery(bbox, 80);
  return places
    .filter((place) => lodging === "either" || place.type === lodging)
    .sort((a, b) => planningScore(a, center) - planningScore(b, center))
    .slice(0, 30);
}

export async function findPlacesAlongRoute(
  points: TrackPoint[]
): Promise<OutdoorPlace[]> {
  if (points.length === 0) return [];

  const lats = points.map((point) => point.lat);
  const lons = points.map((point) => point.lon);
  const bbox = `${Math.min(...lats) - 0.04},${Math.min(...lons) - 0.04},${Math.max(...lats) + 0.04},${Math.max(...lons) + 0.04}`;
  const places = await runOverpassQuery(bbox, 50);
  return places.sort((a, b) => a.name.localeCompare(b.name)).slice(0, 40);
}

async function runOverpassQuery(bbox: string, limit: number): Promise<OutdoorPlace[]> {
  const selectors = [
    '["tourism"="alpine_hut"]',
    '["tourism"="wilderness_hut"]',
    '["tourism"="camp_site"]',
    '["amenity"="shelter"]',
    '["shelter_type"]'
  ];
  const body = selectors
    .flatMap((selector) => [
      `node${selector}(${bbox});`,
      `way${selector}(${bbox});`,
      `relation${selector}(${bbox});`
    ])
    .join("\n      ");
  const query = `
    [out:json][timeout:20];
    (
      ${body}
    );
    out center tags ${limit};
  `;
  const url = `https://overpass-api.de/api/interpreter?data=${encodeURIComponent(query)}`;

  const response = await fetch(url, {
    headers: { Accept: "application/json", "User-Agent": "trace-itinerary-studio/0.1" }
  });
  if (!response.ok) {
    throw new Error(`Overpass HTTP ${response.status}: ${await response.text()}`);
  }

  const data = (await response.json()) as {
    elements?: Array<{
      type: string;
      id: number;
      lat?: number;
      lon?: number;
      center?: { lat?: number; lon?: number };
      tags?: Record<string, string>;
    }>;
  };

  return (data.elements ?? [])
    .map((element): OutdoorPlace | undefined => {
      const lat = element.lat ?? element.center?.lat;
      const lon = element.lon ?? element.center?.lon;
      if (lat === undefined || lon === undefined) return undefined;

      const tags = element.tags ?? {};
      if (tags.access === "private") return undefined;

      const type = classifyOutdoorPlace(tags);
      return {
        id: `${element.type}/${element.id}`,
        name:
          tags.name ??
          (type === "refuge" ? "Unnamed refuge or shelter" : "Unnamed camping candidate"),
        type,
        lat,
        lon,
        tags
      };
    })
    .filter((place): place is OutdoorPlace => Boolean(place));
}

function classifyOutdoorPlace(tags: Record<string, string>): OutdoorPlace["type"] {
  if (tags.tourism === "camp_site" || tags.camp_site === "basic" || tags.tents === "yes") {
    return "camping";
  }
  return "refuge";
}

function planningScore(place: OutdoorPlace, center: Coordinate): number {
  const refugeBonus = place.type === "refuge" ? -3 : 0;
  const unnamedPenalty = /^Unnamed/.test(place.name) ? 5 : 0;
  return Math.abs(haversineKm(place, center) - 12) + refugeBonus + unnamedPenalty;
}
