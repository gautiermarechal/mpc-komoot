import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

type Coordinate = {
  lat: number;
  lon: number;
};

type RoutePoint = Coordinate & {
  ele?: number;
  name?: string;
};

type RoutePlan = {
  name: string;
  requestedDistanceKm?: number;
  actualDistanceKm?: number;
  ascentM?: number;
  descentM?: number;
  points: RoutePoint[];
  waypoints: RoutePoint[];
  warnings: string[];
  source: "openrouteservice" | "draft";
};

const CreateHikingGpxInput = z.object({
  request: z
    .string()
    .min(5)
    .describe("Natural-language hiking request, for example: '12 km loop hike from Chamonix with viewpoints'."),
  start: z
    .string()
    .optional()
    .describe("Optional start place name or coordinates as 'lat,lon'. If omitted, the server tries to infer it from the request."),
  end: z
    .string()
    .optional()
    .describe("Optional end place name or coordinates as 'lat,lon'. Omit for loop hikes."),
  distanceKm: z
    .number()
    .positive()
    .max(80)
    .optional()
    .describe("Optional target hiking distance in kilometers."),
  routeName: z.string().optional().describe("Optional GPX route name."),
  outputDir: z
    .string()
    .optional()
    .describe("Optional output directory. Defaults to ./output relative to the current working directory.")
});

const server = new McpServer({
  name: "mcp-komoot-gpx",
  version: "0.1.0"
});

server.tool(
  "create_hiking_gpx",
  "Create a Komoot-compatible GPX file for a hiking itinerary from a natural-language request.",
  CreateHikingGpxInput.shape,
  async (input) => {
    const parsed = parseHikingRequest(input.request);
    const routeName = input.routeName ?? parsed.name ?? "Hiking itinerary";
    const targetDistanceKm = input.distanceKm ?? parsed.distanceKm ?? 10;
    const startText = input.start ?? parsed.start;
    const endText = input.end ?? parsed.end;

    if (!startText) {
      return {
        content: [
          {
            type: "text",
            text:
              "I need a start location to create the GPX. Include a place name like 'from Chamonix' or coordinates like '45.9237,6.8694'."
          }
        ],
        isError: true
      };
    }

    let plan: RoutePlan;
    try {
      plan = await createHikingPlan({
        request: input.request,
        routeName,
        startText,
        endText,
        targetDistanceKm,
        loop: parsed.loop || !endText
      });
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Could not create the hiking GPX: ${errorMessage(error)}`
          }
        ],
        isError: true
      };
    }

    const outputDir = path.resolve(input.outputDir ?? "output");
    await mkdir(outputDir, { recursive: true });

    const fileName = `${slugify(routeName)}-${timestamp()}.gpx`;
    const filePath = path.join(outputDir, fileName);
    await writeFile(filePath, renderGpx(plan), "utf8");

    const warningText = plan.warnings.length > 0 ? `\n\nWarnings:\n${plan.warnings.map((warning) => `- ${warning}`).join("\n")}` : "";
    const stats = [
      plan.actualDistanceKm ? `Distance: ${plan.actualDistanceKm.toFixed(1)} km` : undefined,
      plan.ascentM !== undefined ? `Ascent: ${Math.round(plan.ascentM)} m` : undefined,
      plan.descentM !== undefined ? `Descent: ${Math.round(plan.descentM)} m` : undefined,
      `Source: ${plan.source}`
    ].filter(Boolean);

    return {
      content: [
        {
          type: "text",
          text: `Created GPX: ${filePath}\n${stats.join("\n")}${warningText}`
        }
      ]
    };
  }
);

async function createHikingPlan(options: {
  request: string;
  routeName: string;
  startText: string;
  endText?: string;
  targetDistanceKm: number;
  loop: boolean;
}): Promise<RoutePlan> {
  const apiKey = process.env.OPENROUTESERVICE_API_KEY;
  const warnings: string[] = [];
  const start = await resolveLocation(options.startText, apiKey, warnings);
  const end = options.endText ? await resolveLocation(options.endText, apiKey, warnings) : undefined;

  if (apiKey) {
    try {
      const waypoints = options.loop
        ? buildLoopWaypoints(start, options.targetDistanceKm)
        : [start, end ?? start];
      const routed = await fetchOpenRouteServiceRoute(waypoints, apiKey);
      if (routed.usedRadiusMeters) {
        warnings.push(`OpenRouteService needed an expanded ${routed.usedRadiusMeters} m snapping radius to find nearby hikable paths.`);
      }
      return {
        name: options.routeName,
        requestedDistanceKm: options.targetDistanceKm,
        actualDistanceKm: routed.distanceKm,
        ascentM: routed.ascentM,
        descentM: routed.descentM,
        points: routed.points,
        waypoints,
        warnings,
        source: "openrouteservice"
      };
    } catch (error) {
      warnings.push(`OpenRouteService routing failed, so a draft GPX was created instead: ${errorMessage(error)}`);
    }
  } else {
    warnings.push("OPENROUTESERVICE_API_KEY is not set, so this is a geometric draft rather than a routed hiking trail.");
  }

  const draftWaypoints = options.loop
    ? buildLoopWaypoints(start, options.targetDistanceKm)
    : [start, end ?? start];
  return {
    name: options.routeName,
    requestedDistanceKm: options.targetDistanceKm,
    actualDistanceKm: estimatePolylineDistanceKm(draftWaypoints),
    points: draftWaypoints,
    waypoints: draftWaypoints,
    warnings,
    source: "draft"
  };
}

function parseHikingRequest(request: string): {
  distanceKm?: number;
  start?: string;
  end?: string;
  loop: boolean;
  name?: string;
} {
  const distanceMatch = request.match(/(\d+(?:[.,]\d+)?)\s*(?:km|kilometers?|kilometres?)/i);
  const distanceKm = distanceMatch ? Number(distanceMatch[1].replace(",", ".")) : undefined;
  const loop = /\b(loop|circular|round trip|back to start|boucle)\b/i.test(request);
  const pointToPoint = parsePointToPointRequest(request);
  const start = pointToPoint?.start ?? firstMatch(request, [
    /\bfrom\s+(-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?)/i,
    /\bstarting\s+(?:from|at|in)\s+(-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?)/i,
    /\bfrom\s+([^,.]+?)(?:\s+(?:to|towards|around|near|with|for|and)\b|\s+[aà]\s+|[,.]|$)/i,
    /\b(?:depuis|de)\s+([^,.]+?)(?:\s+(?:to|towards|vers|around|near|with|for|and)\b|\s+[aà]\s+|[,.]|$)/i,
    /\bstarting\s+(?:from|at|in)\s+([^,.]+?)(?:\s+(?:to|towards|around|near|with|for|and)\b|\s+[aà]\s+|[,.]|$)/i,
    /\baround\s+([^,.]+?)(?:\s+(?:with|for|and)\b|[,.]|$)/i
  ]);
  const end = pointToPoint?.end ?? firstMatch(request, [
    /\bto\s+(-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?)/i,
    /\bto\s+([^,.]+?)(?:\s+(?:from|with|for|and)\b|[,.]|$)/i,
    /\s+[aà]\s+([^,.]+?)(?:\s+(?:from|with|for|and)\b|[,.]|$)/i,
    /\bvers\s+([^,.]+?)(?:\s+(?:from|with|for|and)\b|[,.]|$)/i,
    /\bending\s+(?:at|in)\s+([^,.]+?)(?:\s+(?:with|for|and)\b|[,.]|$)/i
  ]);

  const nameParts = ["Hiking"];
  if (distanceKm) nameParts.push(`${distanceKm} km`);
  if (start) nameParts.push(loop ? `loop from ${start}` : `from ${start}`);
  if (start && end && !loop) nameParts.push(`to ${end}`);

  return {
    distanceKm,
    start,
    end: loop ? undefined : end,
    loop,
    name: nameParts.length > 1 ? nameParts.join(" ") : undefined
  };
}

function parsePointToPointRequest(request: string): { start: string; end: string } | undefined {
  const match = request.match(
    /\b(?:from|depuis|de)\s+(.+?)\s+(?:to|vers|[aà])\s+([^,.]+?)(?:[,.]|$)/i
  );
  if (!match?.[1] || !match[2]) return undefined;
  return {
    start: match[1].trim(),
    end: match[2].trim()
  };
}

function firstMatch(value: string, patterns: RegExp[]): string | undefined {
  for (const pattern of patterns) {
    const match = value.match(pattern);
    if (match?.[1]) return match[1].trim();
  }
  return undefined;
}

async function resolveLocation(text: string, apiKey: string | undefined, warnings: string[]): Promise<Coordinate> {
  const coordinate = parseCoordinate(text);
  if (coordinate) return coordinate;
  if (!apiKey) {
    throw new Error(`Cannot geocode '${text}' without OPENROUTESERVICE_API_KEY. Provide coordinates or set the API key.`);
  }

  const url = new URL("https://api.openrouteservice.org/geocode/search");
  url.searchParams.set("text", text);
  url.searchParams.set("size", "1");

  const response = await fetch(url, {
    headers: {
      Authorization: apiKey
    }
  });
  if (!response.ok) {
    throw new Error(`Geocoding failed for '${text}' with HTTP ${response.status}`);
  }

  const data = (await response.json()) as {
    features?: Array<{ geometry?: { coordinates?: [number, number] }; properties?: { label?: string } }>;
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

async function fetchOpenRouteServiceRoute(waypoints: Coordinate[], apiKey: string): Promise<{
  points: RoutePoint[];
  distanceKm: number;
  ascentM?: number;
  descentM?: number;
  usedRadiusMeters?: number;
}> {
  const attempts = [undefined, 1000, 2500, 5000];
  let lastError: string | undefined;

  for (const radiusMeters of attempts) {
    const response = await fetch("https://api.openrouteservice.org/v2/directions/foot-hiking/geojson", {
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
      distanceKm: (feature.properties?.summary?.distance ?? estimatePolylineDistanceKm(coordinates.map(([lon, lat]) => ({ lon, lat })))) / 1000,
      ascentM: feature.properties?.summary?.ascent,
      descentM: feature.properties?.summary?.descent,
      usedRadiusMeters: radiusMeters
    };
  }

  throw new Error(lastError ?? "routing failed");
}

function buildLoopWaypoints(start: Coordinate, targetDistanceKm: number): Coordinate[] {
  const radiusKm = Math.max(0.5, targetDistanceKm / 4.8);
  const bearings = [45, 135, 225];
  return [start, ...bearings.map((bearing) => destinationPoint(start, radiusKm, bearing)), start];
}

function destinationPoint(start: Coordinate, distanceKm: number, bearingDegrees: number): Coordinate {
  const radiusKm = 6371;
  const bearing = toRadians(bearingDegrees);
  const lat1 = toRadians(start.lat);
  const lon1 = toRadians(start.lon);
  const angularDistance = distanceKm / radiusKm;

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

function estimatePolylineDistanceKm(points: Coordinate[]): number {
  let distance = 0;
  for (let index = 1; index < points.length; index += 1) {
    distance += haversineKm(points[index - 1], points[index]);
  }
  return distance;
}

function haversineKm(a: Coordinate, b: Coordinate): number {
  const radiusKm = 6371;
  const dLat = toRadians(b.lat - a.lat);
  const dLon = toRadians(b.lon - a.lon);
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * radiusKm * Math.asin(Math.sqrt(h));
}

function renderGpx(plan: RoutePlan): string {
  const now = new Date().toISOString();
  const trackPoints = plan.points
    .map((point) => {
      const elevation = point.ele !== undefined ? `\n        <ele>${escapeXml(point.ele.toFixed(1))}</ele>` : "";
      return `      <trkpt lat="${point.lat.toFixed(7)}" lon="${point.lon.toFixed(7)}">${elevation}\n      </trkpt>`;
    })
    .join("\n");
  const waypoints = plan.waypoints
    .map((point, index) => {
      const name = point.name ?? (index === 0 ? "Start" : index === plan.waypoints.length - 1 ? "Finish" : `Waypoint ${index}`);
      return `  <wpt lat="${point.lat.toFixed(7)}" lon="${point.lon.toFixed(7)}">\n    <name>${escapeXml(name)}</name>\n  </wpt>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="mcp-komoot-gpx" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>${escapeXml(plan.name)}</name>
    <desc>${escapeXml(buildDescription(plan))}</desc>
    <time>${now}</time>
  </metadata>
${waypoints}
  <trk>
    <name>${escapeXml(plan.name)}</name>
    <type>hiking</type>
    <trkseg>
${trackPoints}
    </trkseg>
  </trk>
</gpx>
`;
}

function buildDescription(plan: RoutePlan): string {
  const parts = [
    "Generated by mcp-komoot-gpx.",
    plan.requestedDistanceKm ? `Requested distance: ${plan.requestedDistanceKm.toFixed(1)} km.` : undefined,
    plan.actualDistanceKm ? `GPX distance: ${plan.actualDistanceKm.toFixed(1)} km.` : undefined,
    plan.ascentM !== undefined ? `Ascent: ${Math.round(plan.ascentM)} m.` : undefined,
    plan.source === "draft" ? "Draft route: verify trail suitability before hiking." : "Routed with OpenRouteService foot-hiking profile."
  ];
  return parts.filter(Boolean).join(" ");
}

function parseCoordinate(value: string): Coordinate | undefined {
  const match = value.trim().match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  if (!match) return undefined;
  const lat = Number(match[1]);
  const lon = Number(match[2]);
  if (Number.isNaN(lat) || Number.isNaN(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return undefined;
  return { lat, lon };
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "hiking-itinerary";
}

function timestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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

await server.connect(new StdioServerTransport());
