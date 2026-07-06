import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

type TrackPoint = {
  lat: number;
  lon: number;
  ele?: number;
};

type Waypoint = TrackPoint & {
  name: string;
};

type ItineraryStats = {
  distanceKm?: number;
  elevationGainM?: number;
  elevationLossM?: number;
  source?: string;
};

type NearbyPlace = {
  id: string;
  name: string;
  type: "refuge" | "camping";
  lat: number;
  lon: number;
  tags: Record<string, string>;
};

type McpTextContent = {
  type: "text";
  text: string;
};

type ItineraryResponse = {
  name: string;
  message: string;
  filePath: string;
  downloadFileName: string;
  gpx: string;
  stats: ItineraryStats;
  nearbyPlaces: NearbyPlace[];
  points: TrackPoint[];
  waypoints: Waypoint[];
  modelName: string;
};

type HikingIntent = {
  mode: "single_day" | "multi_day";
  request: string;
  region?: string;
  start?: string;
  end?: string;
  days?: number;
  nights?: number;
  distanceKm?: number;
  loop: boolean;
  lodging?: "refuge" | "camping" | "either";
  mustVisit?: string;
  difficulty?: "easy" | "moderate" | "hard";
};

const traceModelName = "OpenRouteService foot-hiking";

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as {
    prompt?: string;
    route?: ItineraryResponse;
    waypoints?: Waypoint[];
  } | null;
  const prompt = body?.prompt?.trim();

  if (body?.route && body.waypoints) {
    return NextResponse.json(await rebuildRouteFromWaypoints(body.route, body.waypoints));
  }

  if (!prompt) {
    return NextResponse.json({ error: "Enter a hiking prompt first." }, { status: 400 });
  }

  const client = new Client({ name: "komoot-gpx-web", version: "0.1.0" });
  const transport = new StdioClientTransport({
    command: "node",
    args: [path.join(process.cwd(), "dist/server.js")],
    env: childProcessEnv()
  });

  try {
    await client.connect(transport);
    const toolRequest = await buildPromptToolRequest(client, prompt);
    const result = await client.callTool({
      name: toolRequest.toolName,
      arguments: toolRequest.arguments
    });

    const text = extractText(result.content);
    if (result.isError) {
      return NextResponse.json({ error: text || "The MCP server could not create this itinerary." }, { status: 400 });
    }

    const filePath = extractFilePath(text);
    if (!filePath) {
      return NextResponse.json({ error: "The MCP server did not return a GPX file path." }, { status: 500 });
    }

    const gpx = await readFile(filePath, "utf8");
    const parsed = parseGpx(gpx);
    const stats = parseStats(text, parsed.points);
    const nearbyPlaces = await findNearbyOutdoorPlaces(parsed.points).catch(() => []);

    return NextResponse.json({
      message: text,
      filePath,
      downloadFileName: path.basename(filePath),
      gpx,
      stats,
      nearbyPlaces,
      modelName: traceModelName,
      ...parsed
    });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Unexpected error while creating the hiking GPX."
      },
      { status: 500 }
    );
  } finally {
    await client.close().catch(() => undefined);
  }
}

async function rebuildRouteFromWaypoints(route: ItineraryResponse, waypoints: Waypoint[]): Promise<ItineraryResponse> {
  if (waypoints.length === 0) {
    return {
      ...route,
      points: [],
      waypoints,
      nearbyPlaces: [],
      gpx: renderGpx(route.name, [], waypoints),
      stats: { ...route.stats, distanceKm: 0, elevationGainM: undefined, elevationLossM: undefined, source: "edited draft" },
      message: updateMessageStats(route.message, 0, "edited draft", undefined, undefined)
    };
  }

  const apiKey = process.env.OPENROUTESERVICE_API_KEY;
  let points: TrackPoint[];
  let distanceKm: number;
  let elevationGainM: number | undefined;
  let elevationLossM: number | undefined;
  let source = "edited draft";

  if (apiKey && waypoints.length > 1) {
    try {
      const routed = await fetchOpenRouteServiceRoute(waypoints, apiKey);
      points = routed.points;
      distanceKm = routed.distanceKm;
      elevationGainM = routed.ascentM ?? estimateElevationGain(points);
      elevationLossM = routed.descentM ?? estimateElevationLoss(points);
      source = routed.usedRadiusMeters
        ? `openrouteservice edited, ${routed.usedRadiusMeters} m snapping`
        : "openrouteservice edited";
    } catch {
      points = buildTrackFromWaypoints(waypoints);
      distanceKm = estimateDistanceKm(points);
      elevationGainM = estimateElevationGain(points);
      elevationLossM = estimateElevationLoss(points);
    }
  } else {
    points = buildTrackFromWaypoints(waypoints);
    distanceKm = estimateDistanceKm(points);
    elevationGainM = estimateElevationGain(points);
    elevationLossM = estimateElevationLoss(points);
  }

  const gpx = renderGpx(route.name, points, waypoints);
  const nearbyPlaces = await findNearbyOutdoorPlaces(points).catch(() => route.nearbyPlaces);

  return {
    ...route,
    gpx,
    message: updateMessageStats(route.message, distanceKm, source, elevationGainM, elevationLossM),
    stats: {
      ...route.stats,
      distanceKm,
      elevationGainM,
      elevationLossM,
      source
    },
    nearbyPlaces,
    points,
    waypoints,
    modelName: traceModelName
  };
}

async function buildPromptToolRequest(client: Client, prompt: string): Promise<{ toolName: string; arguments: Record<string, unknown> }> {
  const intentResult = await client.callTool({
    name: "interpret_hiking_prompt",
    arguments: { request: prompt }
  });
  const intent = parseIntent(extractText(intentResult.content), prompt);
  return {
    toolName: intent.mode === "multi_day" ? "plan_multi_day_hike" : "create_hiking_gpx",
    arguments: buildToolArguments(intent)
  };
}

function extractText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .filter((item): item is McpTextContent => {
      return typeof item === "object" && item !== null && "type" in item && item.type === "text" && "text" in item;
    })
    .map((item) => item.text)
    .join("\n");
}

function parseIntent(text: string, prompt: string): HikingIntent {
  const parsed = JSON.parse(text) as Partial<HikingIntent>;
  const hasMultiDayDuration =
    (parsed.days !== undefined && parsed.days >= 2) ||
    (parsed.nights !== undefined && parsed.nights >= 1);

  return {
    mode: hasMultiDayDuration ? "multi_day" : "single_day",
    request: prompt,
    region: parsed.region,
    start: parsed.start,
    end: parsed.end,
    days: parsed.days,
    nights: parsed.nights,
    distanceKm: parsed.distanceKm !== undefined && parsed.distanceKm > 0 ? parsed.distanceKm : undefined,
    loop: Boolean(parsed.loop),
    lodging: parsed.lodging,
    mustVisit: parsed.mustVisit,
    difficulty: parsed.difficulty
  };
}

function buildToolArguments(intent: HikingIntent): Record<string, unknown> {
  const outputDir = path.join(process.cwd(), "output");
  if (intent.mode === "multi_day") {
    return removeUndefined({
      request: intent.request,
      region: intent.region,
      days: intent.days,
      nights: intent.nights,
      lodging: intent.lodging,
      mustVisit: intent.mustVisit,
      loop: intent.loop,
      outputDir
    });
  }

  return removeUndefined({
    request: intent.request,
    start: intent.start ?? intent.region,
    end: intent.end,
    distanceKm: intent.distanceKm,
    outputDir
  });
}

function removeUndefined(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));
}

function extractFilePath(text: string): string | undefined {
  return text.match(/Created GPX:\s*(.+?\.gpx)/)?.[1]?.trim();
}

function parseGpx(gpx: string): { name: string; points: TrackPoint[]; waypoints: Waypoint[] } {
  const name = unescapeXml(gpx.match(/<metadata>[\s\S]*?<name>([\s\S]*?)<\/name>/)?.[1]?.trim() ?? "Hiking itinerary");
  const points = Array.from(gpx.matchAll(/<trkpt lat="([^"]+)" lon="([^"]+)">([\s\S]*?)<\/trkpt>/g)).map((match) => {
    const eleMatch = match[3].match(/<ele>([^<]+)<\/ele>/);
    return {
      lat: Number(match[1]),
      lon: Number(match[2]),
      ele: eleMatch ? Number(eleMatch[1]) : undefined
    };
  });
  const waypoints = Array.from(gpx.matchAll(/<wpt lat="([^"]+)" lon="([^"]+)">([\s\S]*?)<\/wpt>/g)).map((match) => {
    const nameMatch = match[3].match(/<name>([\s\S]*?)<\/name>/);
    return {
      lat: Number(match[1]),
      lon: Number(match[2]),
      name: unescapeXml(nameMatch?.[1]?.trim() ?? "Waypoint")
    };
  });

  return { name, points, waypoints };
}

function parseStats(message: string, points: TrackPoint[]): ItineraryStats {
  const distanceKm = numberFromMessage(message, /Distance:\s*([\d.]+)\s*km/i);
  const elevationGainM = numberFromMessage(message, /Ascent:\s*([\d.]+)\s*m/i) ?? estimateElevationGain(points);
  const elevationLossM = numberFromMessage(message, /Descent:\s*([\d.]+)\s*m/i) ?? estimateElevationLoss(points);
  const source = message.match(/Source:\s*([^\n]+)/i)?.[1]?.trim();

  return {
    distanceKm,
    elevationGainM,
    elevationLossM,
    source
  };
}

async function fetchOpenRouteServiceRoute(waypoints: TrackPoint[], apiKey: string): Promise<{
  points: TrackPoint[];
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
      distanceKm: (feature.properties?.summary?.distance ?? estimateDistanceKm(coordinates.map(([lon, lat]) => ({ lon, lat })))) / 1000,
      ascentM: feature.properties?.summary?.ascent,
      descentM: feature.properties?.summary?.descent,
      usedRadiusMeters: radiusMeters
    };
  }

  throw new Error(lastError ?? "routing failed");
}

function buildTrackFromWaypoints(waypoints: Waypoint[]): TrackPoint[] {
  if (waypoints.length < 2) return waypoints;

  const points: TrackPoint[] = [];
  for (let index = 0; index < waypoints.length - 1; index += 1) {
    const start = waypoints[index];
    const end = waypoints[index + 1];
    const segmentDistanceKm = haversineKm(start, end);
    const steps = Math.max(1, Math.ceil(segmentDistanceKm * 12));

    if (index === 0) points.push(start);
    for (let step = 1; step <= steps; step += 1) {
      const ratio = step / steps;
      points.push({
        lat: interpolate(start.lat, end.lat, ratio),
        lon: interpolate(start.lon, end.lon, ratio),
        ele:
          start.ele !== undefined && end.ele !== undefined
            ? interpolate(start.ele, end.ele, ratio)
            : undefined
      });
    }
  }

  return points;
}

function renderGpx(name: string, points: TrackPoint[], waypoints: Waypoint[]): string {
  const trackPoints = points
    .map((point) => {
      const elevation = point.ele !== undefined ? `\n        <ele>${escapeXml(point.ele.toFixed(1))}</ele>` : "";
      return `      <trkpt lat="${point.lat.toFixed(7)}" lon="${point.lon.toFixed(7)}">${elevation}\n      </trkpt>`;
    })
    .join("\n");
  const waypointXml = waypoints
    .map((waypoint) => {
      return `  <wpt lat="${waypoint.lat.toFixed(7)}" lon="${waypoint.lon.toFixed(7)}">\n    <name>${escapeXml(waypoint.name)}</name>\n  </wpt>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="mcp-komoot-gpx" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>${escapeXml(name)}</name>
    <desc>Edited in mcp-komoot-gpx.</desc>
    <time>${new Date().toISOString()}</time>
  </metadata>
${waypointXml}
  <trk>
    <name>${escapeXml(name)}</name>
    <type>hiking</type>
    <trkseg>
${trackPoints}
    </trkseg>
  </trk>
</gpx>
`;
}

function updateMessageStats(
  message: string,
  distanceKm: number,
  source: string,
  elevationGainM: number | undefined,
  elevationLossM: number | undefined
): string {
  const replacements = new Map([
    ["Distance", `Distance: ${distanceKm.toFixed(1)} km`],
    ["Ascent", elevationGainM === undefined ? undefined : `Ascent: ${Math.round(elevationGainM)} m`],
    ["Descent", elevationLossM === undefined ? undefined : `Descent: ${Math.round(elevationLossM)} m`],
    ["Source", `Source: ${source}`]
  ]);
  const seen = new Set<string>();
  const nextLines = message.split("\n").map((line) => {
    for (const [label, replacement] of replacements) {
      if (new RegExp(`^${label}:`, "i").test(line)) {
        seen.add(label);
        return replacement ?? line;
      }
    }
    return line;
  });

  for (const [label, replacement] of replacements) {
    if (replacement && !seen.has(label)) nextLines.push(replacement);
  }

  return nextLines.join("\n");
}

function estimateDistanceKm(points: TrackPoint[]): number {
  let distance = 0;
  for (let index = 1; index < points.length; index += 1) {
    distance += haversineKm(points[index - 1], points[index]);
  }
  return distance;
}

function numberFromMessage(message: string, pattern: RegExp): number | undefined {
  const match = message.match(pattern);
  if (!match?.[1]) return undefined;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function estimateElevationGain(points: TrackPoint[]): number | undefined {
  const elevations = points.map((point) => point.ele).filter((ele): ele is number => typeof ele === "number");
  if (elevations.length < 2) return undefined;

  let gain = 0;
  for (let index = 1; index < elevations.length; index += 1) {
    gain += Math.max(0, elevations[index] - elevations[index - 1]);
  }
  return gain;
}

function estimateElevationLoss(points: TrackPoint[]): number | undefined {
  const elevations = points.map((point) => point.ele).filter((ele): ele is number => typeof ele === "number");
  if (elevations.length < 2) return undefined;

  let loss = 0;
  for (let index = 1; index < elevations.length; index += 1) {
    loss += Math.max(0, elevations[index - 1] - elevations[index]);
  }
  return loss;
}

function haversineKm(a: TrackPoint, b: TrackPoint): number {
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

function interpolate(start: number, end: number, ratio: number): number {
  return start + (end - start) * ratio;
}

function toRadians(value: number): number {
  return (value * Math.PI) / 180;
}

async function findNearbyOutdoorPlaces(points: TrackPoint[]): Promise<NearbyPlace[]> {
  if (points.length === 0) return [];

  const bbox = expandedBoundingBox(points, 0.04);
  const query = `
    [out:json][timeout:15];
    (
      node["tourism"="alpine_hut"](${bbox});
      way["tourism"="alpine_hut"](${bbox});
      relation["tourism"="alpine_hut"](${bbox});
      node["tourism"="wilderness_hut"](${bbox});
      way["tourism"="wilderness_hut"](${bbox});
      relation["tourism"="wilderness_hut"](${bbox});
      node["tourism"="camp_site"](${bbox});
      way["tourism"="camp_site"](${bbox});
      relation["tourism"="camp_site"](${bbox});
      node["amenity"="shelter"](${bbox});
      way["amenity"="shelter"](${bbox});
      relation["amenity"="shelter"](${bbox});
      node["shelter_type"](${bbox});
      way["shelter_type"](${bbox});
      relation["shelter_type"](${bbox});
    );
    out center tags 50;
  `;
  const url = `https://overpass-api.de/api/interpreter?data=${encodeURIComponent(query)}`;

  const response = await fetch(url, {
    headers: {
      Accept: "application/json",
      "User-Agent": "mcp-komoot-gpx/0.1"
    }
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
    .map((element): NearbyPlace | undefined => {
      const lat = element.lat ?? element.center?.lat;
      const lon = element.lon ?? element.center?.lon;
      if (lat === undefined || lon === undefined) return undefined;

      const tags = element.tags ?? {};
      const type = classifyOutdoorPlace(tags);
      const fallbackName = type === "refuge" ? "Unnamed refuge or shelter" : "Unnamed camping candidate";

      return {
        id: `${element.type}/${element.id}`,
        name: tags.name ?? fallbackName,
        type,
        lat,
        lon,
        tags
      };
    })
    .filter((place): place is NearbyPlace => Boolean(place))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, 40);
}

function expandedBoundingBox(points: TrackPoint[], paddingDegrees: number): string {
  const lats = points.map((point) => point.lat);
  const lons = points.map((point) => point.lon);
  const south = Math.min(...lats) - paddingDegrees;
  const west = Math.min(...lons) - paddingDegrees;
  const north = Math.max(...lats) + paddingDegrees;
  const east = Math.max(...lons) + paddingDegrees;
  return `${south},${west},${north},${east}`;
}

function classifyOutdoorPlace(tags: Record<string, string>): NearbyPlace["type"] {
  if (tags.tourism === "camp_site" || tags.camp_site === "basic" || tags.tents === "yes") return "camping";
  return "refuge";
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function unescapeXml(value: string): string {
  return value
    .replaceAll("&apos;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&gt;", ">")
    .replaceAll("&lt;", "<")
    .replaceAll("&amp;", "&");
}

function childProcessEnv(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === "string")
  );
}
