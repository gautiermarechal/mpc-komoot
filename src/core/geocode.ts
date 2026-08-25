import { parseCoordinate } from "./geo";
import type { Coordinate } from "./types";

export async function resolveLocation(
  text: string,
  apiKey: string | undefined,
  warnings: string[]
): Promise<Coordinate> {
  const coordinate = parseCoordinate(text);
  if (coordinate) return coordinate;

  if (!apiKey) {
    throw new Error(
      `Cannot geocode '${text}' without OPENROUTESERVICE_API_KEY. Provide coordinates like '45.92,6.87' or set the key.`
    );
  }

  const url = new URL("https://api.openrouteservice.org/geocode/search");
  url.searchParams.set("text", text);
  url.searchParams.set("size", "1");

  const response = await fetch(url, { headers: { Authorization: apiKey } });
  if (!response.ok) {
    throw new Error(`Geocoding failed for '${text}' with HTTP ${response.status}`);
  }

  const data = (await response.json()) as {
    features?: Array<{
      geometry?: { coordinates?: [number, number] };
      properties?: { label?: string };
    }>;
  };
  const feature = data.features?.[0];
  const coordinates = feature?.geometry?.coordinates;
  if (!coordinates) {
    throw new Error(`No geocoding result found for '${text}'`);
  }
  if (feature.properties?.label) {
    warnings.push(`Resolved '${text}' as '${feature.properties.label}'.`);
  }
  return { lon: coordinates[0], lat: coordinates[1] };
}
