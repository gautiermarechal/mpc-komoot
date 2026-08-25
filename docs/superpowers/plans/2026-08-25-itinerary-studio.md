# Itinerary Studio ("Trace") Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prompt-to-itinerary app for hikes and runs — route on a map with stats and an elevation graph, editable/draggable waypoints, save + GPX download — backed by a shared core library that also powers an MCP server for any agent.

**Architecture:** Extract all planning logic (LLM intent interpretation, ORS geocoding/routing, Overpass lookups, GPX rendering, file store) into `src/core/`. The MCP server (`src/mcp/server.ts`) and the Next.js API routes become thin consumers of that core — the current subprocess-spawning + text-parsing bridge is deleted. The frontend is rebuilt from scratch (dark theme, dnd-kit waypoint list, glass elevation overlay on a full-bleed map).

**Tech Stack:** Next.js 16 (App Router), React 19, Tailwind 4, react-leaflet 5 + Leaflet (OpenTopoMap tiles), @dnd-kit (already installed), @modelcontextprotocol/sdk, zod, OpenRouteService API, Overpass API, OpenRouter free models / Ollama, vitest (new), tsup (new).

**Spec:** `docs/superpowers/specs/2026-08-25-itinerary-studio-spec.md` — read it before executing; it records every product decision this plan implements.

## Global Constraints

- Free services only: OpenRouteService free key, Overpass public API, OpenRouter model `meta-llama/llama-3.3-70b-instruct:free` (default) or local Ollama `qwen2.5:7b-instruct`. No paid APIs.
- LLM interpretation is mandatory in the generation flow — no deterministic regex fallback.
- Node >= 20 (`engines` already set). `"type": "module"` — everything is ESM.
- Core modules (`src/core/`) use **extensionless relative imports** (e.g. `import { haversineKm } from "./geo"`) — they must compile under Next (bundler resolution), tsx, tsup, and vitest.
- Client components may import from core only: **types** from `src/core/types` (type-only, erased at build) and **pure math** from `src/core/geo` (no Node APIs). Never import any other core runtime module into client components.
- New dependencies allowed by this plan: `vitest` and `tsup` (dev). Nothing else.
- Env vars (all read at call time, never at module top level): `OPENROUTESERVICE_API_KEY` (required to generate), `OPENROUTER_API_KEY`, `OPENROUTER_MODEL`, `OLLAMA_BASE_URL`, `OLLAMA_MODEL`, `ITINERARY_DATA_DIR`.
- Run tests with `npx vitest run <file>` per task; full suite + `npm run typecheck` before each commit.
- The existing `output/*.gpx` files are user data — never delete them.

---

## File Structure

**Created:**

| File | Responsibility |
|---|---|
| `src/core/types.ts` | All shared domain types (single source of truth) |
| `src/core/geo.ts` | Pure geometry/elevation math + coordinate parsing |
| `src/core/gpx.ts` | GPX 1.1 rendering (waypoints + one or more tracks) |
| `src/core/store.ts` | File-based itinerary store (`data/itineraries/*.json`) |
| `src/core/geocode.ts` | ORS geocoding with `lat,lon` short-circuit |
| `src/core/routing.ts` | ORS directions client (activity → profile), loop waypoint builder |
| `src/core/overpass.ts` | Refuge/camping candidate lookup (Overpass) |
| `src/core/interpret.ts` | Mandatory LLM prompt→intent (OpenRouter free → Ollama) |
| `src/core/planner.ts` | Single-day generation + rebuild-from-waypoints |
| `src/core/multiday.ts` | Multi-day planner (ported from old `src/server.ts`) |
| `src/mcp/server.ts` | MCP server: 5 thin tools over the core |
| `scripts/mcp-smoke.mjs` | MCP stdio smoke check (lists tools, asserts names) |
| `app/api/itinerary/reroute/route.ts` | POST rebuild-from-waypoints |
| `app/api/itineraries/route.ts` | GET list / POST save |
| `app/api/itineraries/[id]/route.ts` | GET one / DELETE one |
| `components/ElevationChart.tsx` | SVG elevation area chart with hover sync |
| `components/WaypointList.tsx` | dnd-kit sortable waypoint list |
| `components/SavedItineraries.tsx` | Saved-itinerary list (load/delete) |
| `tests/*.test.ts` | Vitest suites (one per core module) |
| `vitest.config.ts` | Vitest config |

**Modified:**

| File | Change |
|---|---|
| `package.json` | Scripts (tsup build, vitest), devDeps |
| `tsconfig.mcp.json` | Becomes typecheck-only (Bundler resolution, noEmit) |
| `app/api/itinerary/route.ts` | Full rewrite: direct core call, no subprocess |
| `app/layout.tsx` | Fonts (Sora + Inter), metadata |
| `app/globals.css` | Full rewrite: dark design tokens + component styles |
| `app/page.tsx` | Full rewrite: new layout/state |
| `components/RouteMap.tsx` | Full rewrite: OpenTopoMap, activity colors, restyled markers |
| `.env.example`, `.gitignore`, `README.md` | New env vars, `data/`, rewritten docs |

**Deleted:** `src/server.ts` (Task 9, after the MCP replacement passes its smoke test).

---

### Task 1: Test infrastructure, core types, and geometry module

**Files:**
- Modify: `package.json`
- Create: `vitest.config.ts`
- Create: `src/core/types.ts`
- Create: `src/core/geo.ts`
- Test: `tests/geo.test.ts`

**Interfaces:**
- Consumes: nothing (first task).
- Produces (used by every later task):
  - Types: `Activity`, `Coordinate`, `TrackPoint`, `Waypoint`, `RouteStats`, `DaySummary`, `Itinerary`, `SavedItinerary`, `ItinerarySummary`, `ItineraryIntent`, `OutdoorPlace`, `RoutedLeg` (exact shapes below).
  - `haversineKm(a: Coordinate, b: Coordinate): number`
  - `polylineDistanceKm(points: Coordinate[]): number`
  - `elevationGainM(points: TrackPoint[]): number | undefined`
  - `elevationLossM(points: TrackPoint[]): number | undefined`
  - `parseCoordinate(text: string): Coordinate | undefined`
  - `destinationPoint(start: Coordinate, distanceKm: number, bearingDegrees: number): Coordinate`
  - `slugify(value: string): string`

- [ ] **Step 1: Install dev dependencies**

```bash
npm install --save-dev vitest tsup
```

- [ ] **Step 2: Add test script and vitest config**

In `package.json` scripts, add `"test": "vitest run"`. Create `vitest.config.ts`:

```ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"]
  }
});
```

- [ ] **Step 3: Create the shared types module**

Create `src/core/types.ts` (types only, no runtime code):

```ts
export type Activity = "hiking" | "running";

export type Coordinate = { lat: number; lon: number };

export type TrackPoint = Coordinate & { ele?: number };

export type Waypoint = TrackPoint & { name: string };

export type RouteStats = {
  distanceKm: number;
  elevationGainM?: number;
  elevationLossM?: number;
  source: string;
};

export type DaySummary = {
  day: number;
  fromName: string;
  toName: string;
  distanceKm: number;
  elevationGainM?: number;
  elevationLossM?: number;
};

export type Itinerary = {
  id: string;
  name: string;
  activity: Activity;
  prompt?: string;
  points: TrackPoint[];
  waypoints: Waypoint[];
  stats: RouteStats;
  days?: DaySummary[];
  warnings: string[];
  createdAt: string;
  updatedAt: string;
};

export type SavedItinerary = Itinerary & { gpx: string };

export type ItinerarySummary = {
  id: string;
  name: string;
  activity: Activity;
  distanceKm: number;
  elevationGainM?: number;
  createdAt: string;
};

export type ItineraryIntent = {
  mode: "single_day" | "multi_day";
  activity: Activity;
  request: string;
  region?: string;
  start?: string;
  end?: string;
  viaPoints?: string[];
  days?: number;
  nights?: number;
  distanceKm?: number;
  loop: boolean;
  lodging?: "refuge" | "camping" | "either";
  mustVisit?: string;
  difficulty?: "easy" | "moderate" | "hard";
};

export type OutdoorPlace = Coordinate & {
  id: string;
  name: string;
  type: "refuge" | "camping";
  tags: Record<string, string>;
};

export type RoutedLeg = {
  points: TrackPoint[];
  distanceKm: number;
  ascentM?: number;
  descentM?: number;
  usedRadiusMeters?: number;
};
```

- [ ] **Step 4: Write the failing geometry tests**

Create `tests/geo.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import {
  destinationPoint,
  elevationGainM,
  elevationLossM,
  haversineKm,
  parseCoordinate,
  polylineDistanceKm,
  slugify
} from "../src/core/geo";

describe("haversineKm", () => {
  it("measures one degree of longitude at the equator as ~111.19 km", () => {
    expect(haversineKm({ lat: 0, lon: 0 }, { lat: 0, lon: 1 })).toBeCloseTo(111.19, 1);
  });

  it("returns 0 for identical points", () => {
    expect(haversineKm({ lat: 45.9, lon: 6.8 }, { lat: 45.9, lon: 6.8 })).toBe(0);
  });
});

describe("polylineDistanceKm", () => {
  it("sums segment distances", () => {
    const points = [
      { lat: 0, lon: 0 },
      { lat: 0, lon: 1 },
      { lat: 0, lon: 2 }
    ];
    expect(polylineDistanceKm(points)).toBeCloseTo(222.39, 1);
  });

  it("returns 0 for fewer than two points", () => {
    expect(polylineDistanceKm([{ lat: 0, lon: 0 }])).toBe(0);
  });
});

describe("elevation gain and loss", () => {
  const points = [
    { lat: 0, lon: 0, ele: 100 },
    { lat: 0, lon: 0.01, ele: 120 },
    { lat: 0, lon: 0.02, ele: 110 },
    { lat: 0, lon: 0.03, ele: 130 }
  ];

  it("sums positive deltas as gain", () => {
    expect(elevationGainM(points)).toBe(40);
  });

  it("sums negative deltas as loss", () => {
    expect(elevationLossM(points)).toBe(10);
  });

  it("returns undefined when fewer than two points carry elevation", () => {
    expect(elevationGainM([{ lat: 0, lon: 0, ele: 100 }, { lat: 0, lon: 1 }])).toBeUndefined();
    expect(elevationLossM([{ lat: 0, lon: 0 }])).toBeUndefined();
  });
});

describe("parseCoordinate", () => {
  it("parses 'lat,lon' with spaces", () => {
    expect(parseCoordinate(" 45.9237 , 6.8694 ")).toEqual({ lat: 45.9237, lon: 6.8694 });
  });

  it("rejects out-of-range and non-coordinate text", () => {
    expect(parseCoordinate("91,0")).toBeUndefined();
    expect(parseCoordinate("0,181")).toBeUndefined();
    expect(parseCoordinate("Chamonix")).toBeUndefined();
  });
});

describe("destinationPoint", () => {
  it("moves ~1 km north as ~0.009 degrees of latitude", () => {
    const result = destinationPoint({ lat: 45, lon: 6 }, 1, 0);
    expect(result.lat).toBeCloseTo(45.008993, 4);
    expect(result.lon).toBeCloseTo(6, 4);
  });
});

describe("slugify", () => {
  it("lowercases, strips accents, and hyphenates", () => {
    expect(slugify("Boucle près de Chamonix!")).toBe("boucle-pres-de-chamonix");
  });

  it("falls back to 'itinerary' for empty input", () => {
    expect(slugify("!!!")).toBe("itinerary");
  });
});
```

- [ ] **Step 5: Run tests to verify they fail**

Run: `npx vitest run tests/geo.test.ts`
Expected: FAIL — cannot resolve `../src/core/geo`.

- [ ] **Step 6: Implement the geometry module**

Create `src/core/geo.ts` (logic lifted from old `src/server.ts:1485-1515,1648-1703` — this becomes the only copy):

```ts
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
```

- [ ] **Step 7: Run tests to verify they pass**

Run: `npx vitest run tests/geo.test.ts`
Expected: PASS (all suites).

- [ ] **Step 8: Commit**

```bash
git add package.json package-lock.json vitest.config.ts src/core/types.ts src/core/geo.ts tests/geo.test.ts
git commit -m "feat: add core types, geometry module, and vitest infrastructure"
```

---

### Task 2: GPX rendering module

**Files:**
- Create: `src/core/gpx.ts`
- Test: `tests/gpx.test.ts`

**Interfaces:**
- Consumes: `Activity`, `TrackPoint`, `Waypoint` from `src/core/types`.
- Produces (used by planner, multiday, MCP server):
  - `type GpxTrack = { name: string; points: TrackPoint[] }`
  - `renderGpx(options: { name: string; activity: Activity; description?: string; waypoints: Waypoint[]; tracks: GpxTrack[] }): string`
  - `escapeXml(value: string): string`

- [ ] **Step 1: Write the failing tests**

Create `tests/gpx.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { escapeXml, renderGpx } from "../src/core/gpx";

const waypoints = [
  { lat: 45.9237, lon: 6.8694, name: "Start & finish" },
  { lat: 45.93, lon: 6.88, name: "Viewpoint" }
];

const track = {
  name: "Day 1",
  points: [
    { lat: 45.9237, lon: 6.8694, ele: 1035.2 },
    { lat: 45.93, lon: 6.88 }
  ]
};

describe("renderGpx", () => {
  const gpx = renderGpx({
    name: "Chamonix <loop>",
    activity: "hiking",
    description: "Test route",
    waypoints,
    tracks: [track]
  });

  it("produces a GPX 1.1 document with escaped metadata name", () => {
    expect(gpx).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(gpx).toContain('<gpx version="1.1"');
    expect(gpx).toContain("<name>Chamonix &lt;loop&gt;</name>");
  });

  it("renders waypoints with escaped names", () => {
    expect(gpx).toContain('<wpt lat="45.9237000" lon="6.8694000">');
    expect(gpx).toContain("<name>Start &amp; finish</name>");
  });

  it("renders track points with optional elevation", () => {
    expect(gpx).toContain('<trkpt lat="45.9237000" lon="6.8694000">');
    expect(gpx).toContain("<ele>1035.2</ele>");
    expect(gpx).toContain("<type>hiking</type>");
  });

  it("renders one <trk> per track for multi-day plans", () => {
    const multi = renderGpx({
      name: "Two days",
      activity: "hiking",
      waypoints: [],
      tracks: [track, { name: "Day 2", points: track.points }]
    });
    expect(multi.match(/<trk>/g)).toHaveLength(2);
    expect(multi).toContain("<name>Day 2</name>");
  });

  it("uses the running type for runs", () => {
    const run = renderGpx({ name: "Run", activity: "running", waypoints: [], tracks: [track] });
    expect(run).toContain("<type>running</type>");
  });
});

describe("escapeXml", () => {
  it("escapes the five XML entities", () => {
    expect(escapeXml(`<a href="x">&'</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;&amp;&apos;&lt;/a&gt;"
    );
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/gpx.test.ts`
Expected: FAIL — cannot resolve `../src/core/gpx`.

- [ ] **Step 3: Implement the GPX module**

Create `src/core/gpx.ts`:

```ts
import type { Activity, TrackPoint, Waypoint } from "./types";

export type GpxTrack = { name: string; points: TrackPoint[] };

export function renderGpx(options: {
  name: string;
  activity: Activity;
  description?: string;
  waypoints: Waypoint[];
  tracks: GpxTrack[];
}): string {
  const waypointXml = options.waypoints
    .map(
      (waypoint) =>
        `  <wpt lat="${waypoint.lat.toFixed(7)}" lon="${waypoint.lon.toFixed(7)}">\n` +
        `    <name>${escapeXml(waypoint.name)}</name>\n` +
        `  </wpt>`
    )
    .join("\n");

  const trackXml = options.tracks
    .map((track) => {
      const trackPoints = track.points
        .map((point) => {
          const elevation =
            point.ele !== undefined
              ? `\n        <ele>${point.ele.toFixed(1)}</ele>`
              : "";
          return (
            `      <trkpt lat="${point.lat.toFixed(7)}" lon="${point.lon.toFixed(7)}">` +
            `${elevation}\n      </trkpt>`
          );
        })
        .join("\n");

      return `  <trk>
    <name>${escapeXml(track.name)}</name>
    <type>${options.activity}</type>
    <trkseg>
${trackPoints}
    </trkseg>
  </trk>`;
    })
    .join("\n");

  const description = options.description
    ? `\n    <desc>${escapeXml(options.description)}</desc>`
    : "";

  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="trace-itinerary-studio" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>${escapeXml(options.name)}</name>${description}
    <time>${new Date().toISOString()}</time>
  </metadata>
${waypointXml}
${trackXml}
</gpx>
`;
}

export function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/gpx.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/gpx.ts tests/gpx.test.ts
git commit -m "feat: add shared GPX rendering module"
```

---

### Task 3: File-based itinerary store

**Files:**
- Create: `src/core/store.ts`
- Test: `tests/store.test.ts`

**Interfaces:**
- Consumes: `SavedItinerary`, `ItinerarySummary` from `src/core/types`.
- Produces (used by MCP server and `app/api/itineraries*` routes):
  - `itineraryDataDir(): string` — `ITINERARY_DATA_DIR` env override, else `<cwd>/data/itineraries`.
  - `saveItinerary(record: SavedItinerary, dataDir?: string): Promise<string>` — writes `<dataDir>/<id>.json`, returns the file path.
  - `listItineraries(dataDir?: string): Promise<ItinerarySummary[]>` — newest first; missing dir → `[]`.
  - `getItinerary(id: string, dataDir?: string): Promise<SavedItinerary | undefined>`
  - `deleteItinerary(id: string, dataDir?: string): Promise<boolean>`
  - Ids must match `/^[a-z0-9-]+$/i` (they are `crypto.randomUUID()` values); anything else throws — this is the path-traversal guard.

- [ ] **Step 1: Write the failing tests**

Create `tests/store.test.ts`:

```ts
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  deleteItinerary,
  getItinerary,
  listItineraries,
  saveItinerary
} from "../src/core/store";
import type { SavedItinerary } from "../src/core/types";

function makeRecord(id: string, createdAt: string): SavedItinerary {
  return {
    id,
    name: `Route ${id}`,
    activity: "hiking",
    points: [{ lat: 45.9, lon: 6.8, ele: 1000 }],
    waypoints: [{ lat: 45.9, lon: 6.8, name: "Start" }],
    stats: { distanceKm: 10.5, elevationGainM: 400, source: "openrouteservice" },
    warnings: [],
    createdAt,
    updatedAt: createdAt,
    gpx: "<gpx />"
  };
}

describe("itinerary store", () => {
  let dataDir: string;

  beforeEach(async () => {
    dataDir = await mkdtemp(path.join(tmpdir(), "trace-store-"));
  });

  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });

  it("saves and reads back a record", async () => {
    const record = makeRecord("aaa-111", "2026-08-25T10:00:00.000Z");
    await saveItinerary(record, dataDir);
    expect(await getItinerary("aaa-111", dataDir)).toEqual(record);
  });

  it("lists summaries newest first", async () => {
    await saveItinerary(makeRecord("older", "2026-08-24T10:00:00.000Z"), dataDir);
    await saveItinerary(makeRecord("newer", "2026-08-25T10:00:00.000Z"), dataDir);
    const summaries = await listItineraries(dataDir);
    expect(summaries.map((summary) => summary.id)).toEqual(["newer", "older"]);
    expect(summaries[0]).toEqual({
      id: "newer",
      name: "Route newer",
      activity: "hiking",
      distanceKm: 10.5,
      elevationGainM: 400,
      createdAt: "2026-08-25T10:00:00.000Z"
    });
  });

  it("returns an empty list when the directory does not exist", async () => {
    expect(await listItineraries(path.join(dataDir, "missing"))).toEqual([]);
  });

  it("returns undefined for a missing id and false when deleting it", async () => {
    expect(await getItinerary("nope", dataDir)).toBeUndefined();
    expect(await deleteItinerary("nope", dataDir)).toBe(false);
  });

  it("deletes an existing record", async () => {
    await saveItinerary(makeRecord("gone", "2026-08-25T10:00:00.000Z"), dataDir);
    expect(await deleteItinerary("gone", dataDir)).toBe(true);
    expect(await getItinerary("gone", dataDir)).toBeUndefined();
  });

  it("rejects ids that are not simple slugs", async () => {
    await expect(getItinerary("../escape", dataDir)).rejects.toThrow(/Invalid itinerary id/);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/store.test.ts`
Expected: FAIL — cannot resolve `../src/core/store`.

- [ ] **Step 3: Implement the store**

Create `src/core/store.ts`:

```ts
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import type { ItinerarySummary, SavedItinerary } from "./types";

export function itineraryDataDir(): string {
  return (
    process.env.ITINERARY_DATA_DIR ??
    path.join(process.cwd(), "data", "itineraries")
  );
}

function fileFor(id: string, dataDir: string): string {
  if (!/^[a-z0-9-]+$/i.test(id)) {
    throw new Error(`Invalid itinerary id: ${id}`);
  }
  return path.join(dataDir, `${id}.json`);
}

export async function saveItinerary(
  record: SavedItinerary,
  dataDir = itineraryDataDir()
): Promise<string> {
  await mkdir(dataDir, { recursive: true });
  const filePath = fileFor(record.id, dataDir);
  await writeFile(filePath, JSON.stringify(record, null, 2), "utf8");
  return filePath;
}

export async function listItineraries(
  dataDir = itineraryDataDir()
): Promise<ItinerarySummary[]> {
  let files: string[];
  try {
    files = await readdir(dataDir);
  } catch {
    return [];
  }

  const summaries: ItinerarySummary[] = [];
  for (const file of files) {
    if (!file.endsWith(".json")) continue;
    try {
      const record = JSON.parse(
        await readFile(path.join(dataDir, file), "utf8")
      ) as SavedItinerary;
      summaries.push({
        id: record.id,
        name: record.name,
        activity: record.activity,
        distanceKm: record.stats.distanceKm,
        elevationGainM: record.stats.elevationGainM,
        createdAt: record.createdAt
      });
    } catch {
      // Skip unreadable records rather than failing the whole listing.
    }
  }

  return summaries.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function getItinerary(
  id: string,
  dataDir = itineraryDataDir()
): Promise<SavedItinerary | undefined> {
  const filePath = fileFor(id, dataDir);
  try {
    return JSON.parse(await readFile(filePath, "utf8")) as SavedItinerary;
  } catch {
    return undefined;
  }
}

export async function deleteItinerary(
  id: string,
  dataDir = itineraryDataDir()
): Promise<boolean> {
  const filePath = fileFor(id, dataDir);
  try {
    await rm(filePath);
    return true;
  } catch {
    return false;
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/store.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/store.ts tests/store.test.ts
git commit -m "feat: add file-based itinerary store"
```

---

### Task 4: Geocoding and routing clients

**Files:**
- Create: `src/core/geocode.ts`
- Create: `src/core/routing.ts`
- Test: `tests/routing.test.ts`

**Interfaces:**
- Consumes: `parseCoordinate`, `destinationPoint`, `polylineDistanceKm` from `src/core/geo`; `Activity`, `Coordinate`, `RoutedLeg` from `src/core/types`.
- Produces (used by planner and multiday):
  - `resolveLocation(text: string, apiKey: string | undefined, warnings: string[]): Promise<Coordinate>` — `lat,lon` strings short-circuit without any network call; place names hit ORS geocoding; pushes a `Resolved '<text>' as '<label>'.` warning when geocoded.
  - `orsProfile(activity: Activity): "foot-hiking" | "foot-walking"` — hiking → `foot-hiking`, running → `foot-walking`.
  - `fetchRoute(waypoints: Coordinate[], activity: Activity, apiKey: string): Promise<RoutedLeg>` — retries with snapping radii `[none, 1000, 2500, 5000]` m; throws with the last error text if all fail.
  - `buildLoopWaypoints(start: Coordinate, targetDistanceKm: number): Coordinate[]` — start + 3 bearing points + start (5 entries).

- [ ] **Step 1: Write the failing tests**

Create `tests/routing.test.ts` (fetch is stubbed globally — no real network):

```ts
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveLocation } from "../src/core/geocode";
import { buildLoopWaypoints, fetchRoute, orsProfile } from "../src/core/routing";

function okRouteResponse(distanceMeters = 5000) {
  return {
    ok: true,
    json: async () => ({
      features: [
        {
          geometry: {
            coordinates: [
              [6.87, 45.92, 1000],
              [6.88, 45.93, 1010]
            ]
          },
          properties: { summary: { distance: distanceMeters, ascent: 120, descent: 80 } }
        }
      ]
    })
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("orsProfile", () => {
  it("maps activities to ORS profiles", () => {
    expect(orsProfile("hiking")).toBe("foot-hiking");
    expect(orsProfile("running")).toBe("foot-walking");
  });
});

describe("fetchRoute", () => {
  it("calls the profile endpoint and maps the GeoJSON response", async () => {
    const fetchMock = vi.fn().mockResolvedValue(okRouteResponse());
    vi.stubGlobal("fetch", fetchMock);

    const leg = await fetchRoute(
      [{ lat: 45.92, lon: 6.87 }, { lat: 45.93, lon: 6.88 }],
      "running",
      "test-key"
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain("/v2/directions/foot-walking/geojson");
    expect(leg.points).toEqual([
      { lon: 6.87, lat: 45.92, ele: 1000 },
      { lon: 6.88, lat: 45.93, ele: 1010 }
    ]);
    expect(leg.distanceKm).toBe(5);
    expect(leg.ascentM).toBe(120);
    expect(leg.descentM).toBe(80);
    expect(leg.usedRadiusMeters).toBeUndefined();
  });

  it("retries with expanding snapping radii and reports the radius used", async () => {
    const failure = { ok: false, status: 404, text: async () => "not found" };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(failure)
      .mockResolvedValueOnce(okRouteResponse());
    vi.stubGlobal("fetch", fetchMock);

    const leg = await fetchRoute([{ lat: 45.92, lon: 6.87 }], "hiking", "test-key");

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const secondBody = JSON.parse(fetchMock.mock.calls[1][1].body as string);
    expect(secondBody.radiuses).toEqual([1000]);
    expect(leg.usedRadiusMeters).toBe(1000);
  });

  it("throws the last error when every attempt fails", async () => {
    const failure = { ok: false, status: 500, text: async () => "boom" };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(failure));

    await expect(
      fetchRoute([{ lat: 45.92, lon: 6.87 }], "hiking", "test-key")
    ).rejects.toThrow(/HTTP 500/);
  });
});

describe("buildLoopWaypoints", () => {
  it("returns start, three bearing points, then start again", () => {
    const start = { lat: 45.9, lon: 6.8 };
    const loop = buildLoopWaypoints(start, 12);
    expect(loop).toHaveLength(5);
    expect(loop[0]).toEqual(start);
    expect(loop[4]).toEqual(start);
    expect(loop[1]).not.toEqual(start);
  });
});

describe("resolveLocation", () => {
  it("short-circuits lat,lon strings without any network call", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const warnings: string[] = [];

    expect(await resolveLocation("45.9237,6.8694", undefined, warnings)).toEqual({
      lat: 45.9237,
      lon: 6.8694
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("geocodes place names and records the resolved label", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          features: [
            {
              geometry: { coordinates: [6.8694, 45.9237] },
              properties: { label: "Chamonix-Mont-Blanc, France" }
            }
          ]
        })
      })
    );
    const warnings: string[] = [];

    const result = await resolveLocation("Chamonix", "test-key", warnings);

    expect(result).toEqual({ lat: 45.9237, lon: 6.8694 });
    expect(warnings).toEqual(["Resolved 'Chamonix' as 'Chamonix-Mont-Blanc, France'."]);
  });

  it("throws without an API key for place names", async () => {
    await expect(resolveLocation("Chamonix", undefined, [])).rejects.toThrow(
      /OPENROUTESERVICE_API_KEY/
    );
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/routing.test.ts`
Expected: FAIL — cannot resolve `../src/core/geocode` / `../src/core/routing`.

- [ ] **Step 3: Implement the geocoding client**

Create `src/core/geocode.ts` (ported from old `src/server.ts:1333-1376`):

```ts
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
```

- [ ] **Step 4: Implement the routing client**

Create `src/core/routing.ts` (ported from old `src/server.ts:1378-1458`, generalized to activity profiles):

```ts
import { destinationPoint, polylineDistanceKm } from "./geo";
import type { Activity, Coordinate, RoutedLeg } from "./types";

const SNAPPING_RADII: Array<number | undefined> = [undefined, 1000, 2500, 5000];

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

  throw new Error(lastError ?? "routing failed");
}

export function buildLoopWaypoints(
  start: Coordinate,
  targetDistanceKm: number
): Coordinate[] {
  const radiusKm = Math.max(0.5, targetDistanceKm / 4.8);
  const bearings = [45, 135, 225];
  return [
    start,
    ...bearings.map((bearing) => destinationPoint(start, radiusKm, bearing)),
    start
  ];
}
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `npx vitest run tests/routing.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/core/geocode.ts src/core/routing.ts tests/routing.test.ts
git commit -m "feat: add geocoding and activity-aware routing clients"
```

---

### Task 5: Overpass outdoor-places module

**Files:**
- Create: `src/core/overpass.ts`
- Test: `tests/overpass.test.ts`

**Interfaces:**
- Consumes: `haversineKm` from `src/core/geo`; `Coordinate`, `OutdoorPlace`, `TrackPoint` from `src/core/types`.
- Produces (used by multiday planner and the generate API for the "nearby places" panel):
  - `findOutdoorPlacesNear(center: Coordinate, lodging: "refuge" | "camping" | "either"): Promise<OutdoorPlace[]>` — ±0.28° bbox around a region center, scored for multi-day planning, max 30.
  - `findPlacesAlongRoute(points: TrackPoint[]): Promise<OutdoorPlace[]>` — bbox of the track ±0.04°, sorted by name, max 40; returns `[]` for an empty track.

- [ ] **Step 1: Write the failing tests**

Create `tests/overpass.test.ts`:

```ts
import { afterEach, describe, expect, it, vi } from "vitest";
import { findOutdoorPlacesNear, findPlacesAlongRoute } from "../src/core/overpass";

const elements = [
  {
    type: "node",
    id: 1,
    lat: 44.05,
    lon: 7.45,
    tags: { name: "Refuge des Merveilles", tourism: "alpine_hut" }
  },
  {
    type: "way",
    id: 2,
    center: { lat: 44.06, lon: 7.46 },
    tags: { name: "Camping du Lac", tourism: "camp_site" }
  },
  {
    type: "node",
    id: 3,
    lat: 44.07,
    lon: 7.47,
    tags: { name: "Private hut", tourism: "alpine_hut", access: "private" }
  }
];

function stubOverpass() {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ elements }) });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("findOutdoorPlacesNear", () => {
  it("classifies refuges and campsites and filters private places", async () => {
    stubOverpass();
    const places = await findOutdoorPlacesNear({ lat: 44.05, lon: 7.45 }, "either");

    expect(places.map((place) => place.id).sort()).toEqual(["node/1", "way/2"]);
    expect(places.find((place) => place.id === "node/1")?.type).toBe("refuge");
    expect(places.find((place) => place.id === "way/2")?.type).toBe("camping");
  });

  it("filters by lodging preference", async () => {
    stubOverpass();
    const places = await findOutdoorPlacesNear({ lat: 44.05, lon: 7.45 }, "camping");
    expect(places.map((place) => place.id)).toEqual(["way/2"]);
  });

  it("throws on an Overpass HTTP error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 429, text: async () => "slow down" })
    );
    await expect(findOutdoorPlacesNear({ lat: 44, lon: 7 }, "either")).rejects.toThrow(
      /Overpass HTTP 429/
    );
  });
});

describe("findPlacesAlongRoute", () => {
  it("returns an empty list for an empty track without calling the network", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await findPlacesAlongRoute([])).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("queries a bbox around the track and sorts places by name", async () => {
    const fetchMock = stubOverpass();
    const places = await findPlacesAlongRoute([
      { lat: 44.05, lon: 7.45 },
      { lat: 44.06, lon: 7.46 }
    ]);

    expect(String(fetchMock.mock.calls[0][0])).toContain("overpass-api.de");
    expect(places.map((place) => place.name)).toEqual([
      "Camping du Lac",
      "Refuge des Merveilles"
    ]);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/overpass.test.ts`
Expected: FAIL — cannot resolve `../src/core/overpass`.

- [ ] **Step 3: Implement the Overpass module**

Create `src/core/overpass.ts` (ported from old `src/server.ts:880-960` and `app/api/itinerary/route.ts:521-607` — the two copies become one):

```ts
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
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/overpass.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/overpass.ts tests/overpass.test.ts
git commit -m "feat: add shared Overpass outdoor-places module"
```

---

### Task 6: Free-LLM prompt interpreter

**Files:**
- Create: `src/core/interpret.ts`
- Test: `tests/interpret.test.ts`

**Interfaces:**
- Consumes: `ItineraryIntent` from `src/core/types`.
- Produces (used by planner):
  - `interpretPrompt(prompt: string, env?: NodeJS.ProcessEnv): Promise<ItineraryIntent>` — OpenRouter free model when `OPENROUTER_API_KEY` is set, otherwise (or on OpenRouter failure) local Ollama; throws a setup-instruction error when both fail. **No deterministic regex fallback.**
  - `normalizeIntent(value: unknown, prompt: string): ItineraryIntent` — exported for tests; coerces untrusted model JSON into a valid intent.
  - `extractJson(text: string): unknown` — exported for tests; strips code fences and grabs the outermost `{...}`.
- Defaults: OpenRouter model `meta-llama/llama-3.3-70b-instruct:free` (`OPENROUTER_MODEL` overrides), Ollama model `qwen2.5:7b-instruct` (`OLLAMA_MODEL` overrides), Ollama URL `http://127.0.0.1:11434` (`OLLAMA_BASE_URL` overrides).

- [ ] **Step 1: Write the failing tests**

Create `tests/interpret.test.ts`:

```ts
import { afterEach, describe, expect, it, vi } from "vitest";
import { extractJson, interpretPrompt, normalizeIntent } from "../src/core/interpret";

const intentJson = JSON.stringify({
  mode: "single_day",
  activity: "running",
  start: "Chamonix",
  distanceKm: 10,
  loop: true
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("interpretPrompt", () => {
  it("uses OpenRouter when OPENROUTER_API_KEY is set", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: "```json\n" + intentJson + "\n```" } }]
      })
    });
    vi.stubGlobal("fetch", fetchMock);

    const intent = await interpretPrompt("10 km running loop from Chamonix", {
      OPENROUTER_API_KEY: "or-key"
    } as NodeJS.ProcessEnv);

    expect(String(fetchMock.mock.calls[0][0])).toContain("openrouter.ai");
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body.model).toBe("meta-llama/llama-3.3-70b-instruct:free");
    expect(intent.activity).toBe("running");
    expect(intent.start).toBe("Chamonix");
    expect(intent.loop).toBe(true);
  });

  it("falls back to Ollama when OpenRouter fails", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 402, text: async () => "quota" })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ response: intentJson }) });
    vi.stubGlobal("fetch", fetchMock);

    const intent = await interpretPrompt("10 km running loop from Chamonix", {
      OPENROUTER_API_KEY: "or-key"
    } as NodeJS.ProcessEnv);

    expect(String(fetchMock.mock.calls[1][0])).toContain("127.0.0.1:11434");
    expect(intent.activity).toBe("running");
  });

  it("uses Ollama directly when no OpenRouter key is set", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ response: intentJson }) });
    vi.stubGlobal("fetch", fetchMock);

    await interpretPrompt("10 km running loop from Chamonix", {} as NodeJS.ProcessEnv);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain("/api/generate");
  });

  it("throws a setup message when every provider fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("ECONNREFUSED")));

    await expect(
      interpretPrompt("10 km loop", {} as NodeJS.ProcessEnv)
    ).rejects.toThrow(/OPENROUTER_API_KEY|Ollama/);
  });
});

describe("normalizeIntent", () => {
  it("forces multi_day when days or nights are present", () => {
    const intent = normalizeIntent({ mode: "single_day", days: 3 }, "3 days in Mercantour");
    expect(intent.mode).toBe("multi_day");
    expect(intent.days).toBe(3);
  });

  it("defaults activity to hiking and loop to false", () => {
    const intent = normalizeIntent({}, "somewhere nice");
    expect(intent.activity).toBe("hiking");
    expect(intent.loop).toBe(false);
    expect(intent.request).toBe("somewhere nice");
  });

  it("drops invalid values instead of failing", () => {
    const intent = normalizeIntent(
      { distanceKm: -4, lodging: "hotel", difficulty: "extreme", viaPoints: "not-an-array" },
      "prompt"
    );
    expect(intent.distanceKm).toBeUndefined();
    expect(intent.lodging).toBeUndefined();
    expect(intent.difficulty).toBeUndefined();
    expect(intent.viaPoints).toBeUndefined();
  });
});

describe("extractJson", () => {
  it("parses fenced and prefixed JSON", () => {
    expect(extractJson('Here you go:\n```json\n{"a":1}\n```')).toEqual({ a: 1 });
  });

  it("throws when there is no JSON object", () => {
    expect(() => extractJson("sorry, no")).toThrow(/no JSON object/);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/interpret.test.ts`
Expected: FAIL — cannot resolve `../src/core/interpret`.

- [ ] **Step 3: Implement the interpreter**

Create `src/core/interpret.ts`:

```ts
import process from "node:process";
import type { ItineraryIntent } from "./types";

const DEFAULT_OPENROUTER_MODEL = "meta-llama/llama-3.3-70b-instruct:free";
const DEFAULT_OLLAMA_MODEL = "qwen2.5:7b-instruct";
const DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434";

const SYSTEM_PROMPT = `You extract itinerary intent for hiking and running routes. Return ONLY a JSON object, no prose.
Schema:
{
  "mode": "single_day" | "multi_day",
  "activity": "hiking" | "running",
  "region"?: string,
  "start"?: string,
  "end"?: string,
  "viaPoints"?: string[],
  "days"?: number,
  "nights"?: number,
  "distanceKm"?: number,
  "loop": boolean,
  "lodging"?: "refuge" | "camping" | "either",
  "mustVisit"?: string,
  "difficulty"?: "easy" | "moderate" | "hard"
}
Rules:
- Do not invent places; only use places mentioned in the request.
- "run", "jog", "trail run", "course", "footing" mean activity "running"; otherwise default to "hiking".
- If the request mentions a number of days or nights, mode is "multi_day".
- "loop", "boucle", "circular", "round trip", "back to start" mean loop true.
- If the request says "passing via/through X in Y", X is mustVisit and Y is region.
- start, end, and viaPoints entries may be place names or "lat,lon" coordinate strings.
- If the start should be reachable by car, choose a road-accessible start.`;

export async function interpretPrompt(
  prompt: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<ItineraryIntent> {
  const failures: string[] = [];

  if (env.OPENROUTER_API_KEY) {
    try {
      return normalizeIntent(await callOpenRouter(prompt, env), prompt);
    } catch (error) {
      failures.push(`OpenRouter: ${errorMessage(error)}`);
    }
  }

  try {
    return normalizeIntent(await callOllama(prompt, env), prompt);
  } catch (error) {
    failures.push(`Ollama: ${errorMessage(error)}`);
  }

  throw new Error(
    "No free LLM interpreter available. Set OPENROUTER_API_KEY (free key at openrouter.ai) " +
      `or run Ollama locally ('ollama pull ${DEFAULT_OLLAMA_MODEL}'). ` +
      `Details: ${failures.join(" | ")}`
  );
}

async function callOpenRouter(prompt: string, env: NodeJS.ProcessEnv): Promise<unknown> {
  const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model: env.OPENROUTER_MODEL ?? DEFAULT_OPENROUTER_MODEL,
      temperature: 0,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: prompt }
      ]
    })
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${await response.text()}`);
  }
  const data = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new Error("empty completion");
  return extractJson(content);
}

async function callOllama(prompt: string, env: NodeJS.ProcessEnv): Promise<unknown> {
  const baseUrl = (env.OLLAMA_BASE_URL ?? DEFAULT_OLLAMA_BASE_URL).replace(/\/$/, "");
  const response = await fetch(`${baseUrl}/api/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: env.OLLAMA_MODEL ?? DEFAULT_OLLAMA_MODEL,
      stream: false,
      format: "json",
      options: { temperature: 0 },
      prompt: `${SYSTEM_PROMPT}\n\nRequest: ${prompt}`
    })
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${await response.text()}`);
  }
  const data = (await response.json()) as { response?: string };
  if (!data.response) throw new Error("empty response");
  return extractJson(data.response);
}

export function extractJson(text: string): unknown {
  const stripped = text.replace(/```(?:json)?/gi, "");
  const start = stripped.indexOf("{");
  const end = stripped.lastIndexOf("}");
  if (start === -1 || end <= start) {
    throw new Error("no JSON object in model output");
  }
  return JSON.parse(stripped.slice(start, end + 1));
}

export function normalizeIntent(value: unknown, prompt: string): ItineraryIntent {
  const record =
    typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)
      : {};

  const days = optionalNumber(record.days);
  const nights = optionalNumber(record.nights);
  const hasMultiDayDuration =
    (days !== undefined && days >= 2) || (nights !== undefined && nights >= 1);

  return {
    mode: hasMultiDayDuration ? "multi_day" : "single_day",
    activity: record.activity === "running" ? "running" : "hiking",
    request: prompt,
    region: optionalString(record.region),
    start: optionalString(record.start),
    end: optionalString(record.end),
    viaPoints: optionalStringArray(record.viaPoints),
    days,
    nights,
    distanceKm: optionalPositiveNumber(record.distanceKm),
    loop: record.loop === true,
    lodging:
      record.lodging === "refuge" ||
      record.lodging === "camping" ||
      record.lodging === "either"
        ? record.lodging
        : undefined,
    mustVisit: optionalString(record.mustVisit),
    difficulty:
      record.difficulty === "easy" ||
      record.difficulty === "moderate" ||
      record.difficulty === "hard"
        ? record.difficulty
        : undefined
  };
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function optionalStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const entries = value.filter(
    (entry): entry is string => typeof entry === "string" && entry.trim() !== ""
  );
  return entries.length > 0 ? entries.map((entry) => entry.trim()) : undefined;
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function optionalPositiveNumber(value: unknown): number | undefined {
  const parsed = optionalNumber(value);
  return parsed !== undefined && parsed > 0 ? parsed : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/interpret.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/interpret.ts tests/interpret.test.ts
git commit -m "feat: add mandatory free-LLM prompt interpreter (OpenRouter free tier + Ollama)"
```

---

### Task 7: Single-day planner and rebuild-from-waypoints

**Files:**
- Create: `src/core/planner.ts`
- Test: `tests/planner.test.ts`

**Interfaces:**
- Consumes: `interpretPrompt` (interpret), `resolveLocation` (geocode), `fetchRoute`, `buildLoopWaypoints` (routing), `elevationGainM`, `elevationLossM` (geo), `renderGpx` (gpx), `planMultiDayItinerary` (multiday — implemented in Task 8; Task 7 only imports it, so **implement Task 8 before running Task 7's full-suite check if executing out of order; in order, create a placeholder is NOT needed because Task 8's module is imported lazily — see Step 3 note**).
- Produces (used by MCP server and API routes):
  - `generateItinerary(options: { prompt: string; activity?: Activity; env?: NodeJS.ProcessEnv }): Promise<SavedItinerary>` — interprets the prompt; `options.activity` overrides the LLM's detected activity; delegates `multi_day` intents to `planMultiDayItinerary`.
  - `rebuildItinerary(options: { name: string; activity: Activity; waypoints: Waypoint[]; prompt?: string; env?: NodeJS.ProcessEnv }): Promise<SavedItinerary>` — reroutes through user-edited waypoints, preserving their names; stats source is `"openrouteservice (edited)"`.
- Naming rule (asserted by tests): `nameFromIntent` produces e.g. `Run 8 km loop from Chamonix`, `Hike from Refuge des Merveilles to Refuge de Nice`.
- Generated waypoint names: `Start`, `Via 1`…`Via n`, `Finish`.
- Default loop distance when the prompt gives none: 12 km hiking, 8 km running.

- [ ] **Step 1: Write the failing tests**

Create `tests/planner.test.ts`:

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ItineraryIntent, RoutedLeg } from "../src/core/types";

vi.mock("../src/core/interpret", () => ({ interpretPrompt: vi.fn() }));
vi.mock("../src/core/geocode", () => ({ resolveLocation: vi.fn() }));
vi.mock("../src/core/multiday", () => ({ planMultiDayItinerary: vi.fn() }));
vi.mock("../src/core/routing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/core/routing")>();
  return { ...actual, fetchRoute: vi.fn() };
});

import { resolveLocation } from "../src/core/geocode";
import { interpretPrompt } from "../src/core/interpret";
import { planMultiDayItinerary } from "../src/core/multiday";
import { generateItinerary, rebuildItinerary } from "../src/core/planner";
import { fetchRoute } from "../src/core/routing";

const env = { OPENROUTESERVICE_API_KEY: "ors-key" } as NodeJS.ProcessEnv;

function intentFixture(overrides: Partial<ItineraryIntent> = {}): ItineraryIntent {
  return {
    mode: "single_day",
    activity: "running",
    request: "8 km running loop from Chamonix",
    start: "Chamonix",
    loop: true,
    distanceKm: 8,
    ...overrides
  };
}

const leg: RoutedLeg = {
  points: [
    { lat: 45.92, lon: 6.87, ele: 1000 },
    { lat: 45.93, lon: 6.88, ele: 1050 }
  ],
  distanceKm: 8.4,
  ascentM: 220,
  descentM: 210
};

beforeEach(() => {
  vi.mocked(interpretPrompt).mockReset().mockResolvedValue(intentFixture());
  vi.mocked(resolveLocation).mockReset().mockResolvedValue({ lat: 45.92, lon: 6.87 });
  vi.mocked(fetchRoute).mockReset().mockResolvedValue(leg);
  vi.mocked(planMultiDayItinerary).mockReset();
});

describe("generateItinerary", () => {
  it("builds a named loop itinerary for a running prompt", async () => {
    const result = await generateItinerary({ prompt: "8 km running loop from Chamonix", env });

    expect(result.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.name).toBe("Run 8 km loop from Chamonix");
    expect(result.activity).toBe("running");
    expect(result.stats).toEqual({
      distanceKm: 8.4,
      elevationGainM: 220,
      elevationLossM: 210,
      source: "openrouteservice"
    });
    expect(result.waypoints[0].name).toBe("Start");
    expect(result.waypoints.at(-1)?.name).toBe("Finish");
    expect(result.gpx).toContain("<type>running</type>");

    const [coords, activity] = vi.mocked(fetchRoute).mock.calls[0];
    expect(coords).toHaveLength(5); // start + 3 bearing points + start
    expect(activity).toBe("running");
  });

  it("routes point-to-point when the intent has an end and no loop", async () => {
    vi.mocked(interpretPrompt).mockResolvedValue(
      intentFixture({ loop: false, end: "Argentiere", distanceKm: undefined, activity: "hiking" })
    );

    const result = await generateItinerary({ prompt: "hike Chamonix to Argentiere", env });

    expect(result.name).toBe("Hike from Chamonix to Argentiere");
    const [coords] = vi.mocked(fetchRoute).mock.calls[0];
    expect(coords).toHaveLength(2);
  });

  it("lets an explicit activity override the model's detection", async () => {
    const result = await generateItinerary({ prompt: "loop from Chamonix", activity: "hiking", env });
    expect(result.activity).toBe("hiking");
    expect(vi.mocked(fetchRoute).mock.calls[0][1]).toBe("hiking");
  });

  it("delegates multi-day intents to the multi-day planner", async () => {
    const multiDayIntent = intentFixture({ mode: "multi_day", days: 3, region: "Mercantour" });
    vi.mocked(interpretPrompt).mockResolvedValue(multiDayIntent);
    const sentinel = { id: "multi" } as Awaited<ReturnType<typeof planMultiDayItinerary>>;
    vi.mocked(planMultiDayItinerary).mockResolvedValue(sentinel);

    const result = await generateItinerary({ prompt: "3 days in Mercantour", env });

    expect(result).toBe(sentinel);
    expect(planMultiDayItinerary).toHaveBeenCalledWith(multiDayIntent, env);
    expect(fetchRoute).not.toHaveBeenCalled();
  });

  it("fails without a start location", async () => {
    vi.mocked(interpretPrompt).mockResolvedValue(
      intentFixture({ start: undefined, region: undefined })
    );
    await expect(generateItinerary({ prompt: "a nice loop", env })).rejects.toThrow(
      /start location/
    );
  });

  it("fails without an OpenRouteService key", async () => {
    await expect(
      generateItinerary({ prompt: "loop", env: {} as NodeJS.ProcessEnv })
    ).rejects.toThrow(/OPENROUTESERVICE_API_KEY/);
  });
});

describe("rebuildItinerary", () => {
  const waypoints = [
    { lat: 45.92, lon: 6.87, name: "Start" },
    { lat: 45.94, lon: 6.9, name: "Custom point" },
    { lat: 45.92, lon: 6.87, name: "Finish" }
  ];

  it("reroutes through the edited waypoints and preserves their names", async () => {
    const result = await rebuildItinerary({
      name: "My edited loop",
      activity: "hiking",
      waypoints,
      env
    });

    expect(vi.mocked(fetchRoute).mock.calls[0][0]).toEqual(waypoints);
    expect(result.waypoints).toEqual(waypoints);
    expect(result.stats.source).toBe("openrouteservice (edited)");
    expect(result.name).toBe("My edited loop");
  });

  it("requires at least two waypoints", async () => {
    await expect(
      rebuildItinerary({ name: "x", activity: "hiking", waypoints: [waypoints[0]], env })
    ).rejects.toThrow(/two waypoints/);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/planner.test.ts`
Expected: FAIL — cannot resolve `../src/core/planner` (the multiday mock keeps the missing Task 8 module from breaking resolution — `vi.mock` replaces it entirely).

- [ ] **Step 3: Implement the planner**

Create `src/core/planner.ts`. Note the **static import of `./multiday`** — in test runs it is mocked; at runtime it exists once Task 8 lands. Executing in plan order, `npx vitest run tests/planner.test.ts` passes before Task 8 exists because the mock intercepts resolution; only `npm run typecheck` needs Task 8, which is why this task's commit runs the single test file, not typecheck.

```ts
import { randomUUID } from "node:crypto";
import process from "node:process";
import { elevationGainM, elevationLossM } from "./geo";
import { resolveLocation } from "./geocode";
import { renderGpx } from "./gpx";
import { interpretPrompt } from "./interpret";
import { planMultiDayItinerary } from "./multiday";
import { buildLoopWaypoints, fetchRoute } from "./routing";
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
  const coords: Coordinate[] =
    loop && via.length === 0
      ? buildLoopWaypoints(start, targetDistanceKm)
      : loop
        ? [start, ...via, start]
        : [start, ...via, end ?? start];

  const leg = await fetchRoute(coords, intent.activity, apiKey);
  if (leg.usedRadiusMeters) {
    warnings.push(
      `Needed an expanded ${leg.usedRadiusMeters} m snapping radius to reach a routable path.`
    );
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
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/planner.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/planner.ts tests/planner.test.ts
git commit -m "feat: add single-day planner with activity override and waypoint rebuild"
```

---

### Task 8: Multi-day planner

**Files:**
- Create: `src/core/multiday.ts`
- Test: `tests/multiday.test.ts`

**Interfaces:**
- Consumes: `resolveLocation` (geocode), `fetchRoute` (routing), `findOutdoorPlacesNear` (overpass), `haversineKm`, `elevationGainM`, `elevationLossM`, `slugify` (geo), `renderGpx` (gpx), types.
- Produces (used by planner Task 7):
  - `planMultiDayItinerary(intent: ItineraryIntent, env: NodeJS.ProcessEnv): Promise<SavedItinerary>` — refuge/camping anchor chain routed day by day; always the hiking profile (a warning is added if the intent asked for running); result has `days: DaySummary[]`, per-day GPX tracks, concatenated `points`, anchor `waypoints` (`Start: X`, `Night 1: Y`, …, `Finish: Z`).
  - `scoreRoutedDay(distanceKm: number, ascentM: number | undefined, targetDayDistanceKm: number): number` — exported for tests.
  - `scoreNextAnchor(current: OutdoorPlace, candidate: OutdoorPlace, chain: OutdoorPlace[], targetDayDistanceKm: number): number` — exported for tests.

This is a **port, not a redesign**, of old `src/server.ts:670-753` (`createMultiDayHikePlan`), `:962-1086` (`selectAndRouteDayPlans`), `:1088-1176` (`planTwoDayLoopViaPlace`), and `:1187-1225` (scoring) — with `fetchOpenRouteServiceRoute(x, apiKey)` replaced by `fetchRoute(x, "hiking", apiKey)`, place lookup replaced by `findOutdoorPlacesNear`, geocoding by `resolveLocation`, and the final assembly returning a `SavedItinerary` instead of writing a file.

- [ ] **Step 1: Write the failing tests**

Create `tests/multiday.test.ts`:

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ItineraryIntent, OutdoorPlace, RoutedLeg } from "../src/core/types";

vi.mock("../src/core/geocode", () => ({ resolveLocation: vi.fn() }));
vi.mock("../src/core/overpass", () => ({ findOutdoorPlacesNear: vi.fn() }));
vi.mock("../src/core/routing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/core/routing")>();
  return { ...actual, fetchRoute: vi.fn() };
});

import { resolveLocation } from "../src/core/geocode";
import { planMultiDayItinerary, scoreNextAnchor, scoreRoutedDay } from "../src/core/multiday";
import { findOutdoorPlacesNear } from "../src/core/overpass";
import { fetchRoute } from "../src/core/routing";

const env = { OPENROUTESERVICE_API_KEY: "ors-key" } as NodeJS.ProcessEnv;

function place(id: string, name: string, lat: number, lon: number): OutdoorPlace {
  return { id, name, type: "refuge", lat, lon, tags: {} };
}

const anchors = [
  place("node/1", "Refuge A", 44.0, 7.4),
  place("node/2", "Refuge B", 44.1, 7.5),
  place("node/3", "Refuge C", 44.2, 7.6)
];

const leg: RoutedLeg = {
  points: [
    { lat: 44.0, lon: 7.4, ele: 1800 },
    { lat: 44.1, lon: 7.5, ele: 2100 }
  ],
  distanceKm: 14,
  ascentM: 600,
  descentM: 400
};

function intentFixture(overrides: Partial<ItineraryIntent> = {}): ItineraryIntent {
  return {
    mode: "multi_day",
    activity: "hiking",
    request: "2 day hike in Mercantour",
    region: "Mercantour",
    days: 2,
    loop: false,
    ...overrides
  };
}

beforeEach(() => {
  vi.mocked(resolveLocation).mockReset().mockResolvedValue({ lat: 44.05, lon: 7.45 });
  vi.mocked(findOutdoorPlacesNear).mockReset().mockResolvedValue(anchors);
  vi.mocked(fetchRoute).mockReset().mockResolvedValue(leg);
});

describe("planMultiDayItinerary", () => {
  it("chains refuge anchors into day plans with summaries and per-day GPX tracks", async () => {
    const result = await planMultiDayItinerary(intentFixture(), env);

    expect(result.days).toHaveLength(2);
    expect(result.days?.[0].day).toBe(1);
    expect(result.days?.[0].distanceKm).toBe(14);
    expect(result.stats.distanceKm).toBe(28);
    expect(result.stats.elevationGainM).toBe(1200);
    expect(result.activity).toBe("hiking");
    expect(result.gpx.match(/<trk>/g)).toHaveLength(2);
    expect(result.waypoints[0].name).toMatch(/^Start:/);
    expect(result.waypoints[1].name).toMatch(/^Night 1:/);
    expect(result.waypoints[2].name).toMatch(/^Finish:/);
    expect(result.warnings.join(" ")).toMatch(/Verify reservations/);
  });

  it("forces the hiking profile and warns when the prompt asked for a run", async () => {
    const result = await planMultiDayItinerary(intentFixture({ activity: "running" }), env);
    expect(result.activity).toBe("hiking");
    expect(result.warnings.join(" ")).toMatch(/multi-day plans use the hiking profile/i);
    expect(vi.mocked(fetchRoute).mock.calls.every((call) => call[1] === "hiking")).toBe(true);
  });

  it("fails when too few anchors exist for the requested days", async () => {
    vi.mocked(findOutdoorPlacesNear).mockResolvedValue(anchors.slice(0, 2));
    await expect(planMultiDayItinerary(intentFixture({ days: 3 }), env)).rejects.toThrow(
      /Only found 2/
    );
  });

  it("fails without a region", async () => {
    await expect(
      planMultiDayItinerary(intentFixture({ region: undefined, start: undefined }), env)
    ).rejects.toThrow(/region/);
  });
});

describe("scoring", () => {
  it("scoreRoutedDay penalizes too-short and too-long days", () => {
    const ideal = scoreRoutedDay(14, 800, 14);
    expect(scoreRoutedDay(4, 800, 14)).toBeGreaterThan(ideal);
    expect(scoreRoutedDay(26, 800, 14)).toBeGreaterThan(ideal);
    expect(scoreRoutedDay(14, 2400, 14)).toBeGreaterThan(ideal);
  });

  it("scoreNextAnchor penalizes anchors that are too close", () => {
    const current = place("node/1", "A", 44.0, 7.4);
    const near = place("node/2", "B", 44.001, 7.401);
    const far = place("node/3", "C", 44.1, 7.5);
    expect(scoreNextAnchor(current, near, [current], 14)).toBeGreaterThan(
      scoreNextAnchor(current, far, [current], 14)
    );
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/multiday.test.ts`
Expected: FAIL — cannot resolve `../src/core/multiday`.

- [ ] **Step 3: Implement the multi-day planner**

Create `src/core/multiday.ts`:

```ts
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
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/multiday.test.ts`
Expected: PASS.

- [ ] **Step 5: Run the full suite**

Run: `npx vitest run`
Expected: PASS — all suites including Task 7's planner tests (its real `./multiday` import now resolves).

- [ ] **Step 6: Commit**

```bash
git add src/core/multiday.ts tests/multiday.test.ts
git commit -m "feat: port multi-day refuge planner onto the shared core"
```

---

### Task 9: New MCP server, build tooling, and deletion of the old server

**Files:**
- Create: `src/mcp/server.ts`
- Create: `scripts/mcp-smoke.mjs`
- Modify: `package.json` (scripts)
- Modify: `tsconfig.mcp.json` (typecheck-only)
- Delete: `src/server.ts`

**Interfaces:**
- Consumes: `generateItinerary` (planner), `saveItinerary`, `listItineraries`, `getItinerary`, `deleteItinerary`, `itineraryDataDir` (store), `slugify` (geo), `SavedItinerary` type.
- Produces: MCP tools `generate_itinerary`, `list_itineraries`, `get_itinerary`, `export_gpx`, `delete_itinerary` over stdio; `dist/server.js` bundle (the `bin` target); `scripts/mcp-smoke.mjs` used again in Task 14's final verification.

- [ ] **Step 1: Make tsconfig.mcp.json a typecheck-only config**

Replace the entire content of `tsconfig.mcp.json` with:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "esModuleInterop": true,
    "forceConsistentCasingInFileNames": true,
    "skipLibCheck": true,
    "noEmit": true,
    "types": ["node"]
  },
  "include": ["src/**/*.ts", "tests/**/*.ts"]
}
```

- [ ] **Step 2: Update package scripts**

In `package.json`, replace the `scripts` block with:

```json
"scripts": {
  "build": "npm run build:mcp && next build",
  "build:mcp": "tsup src/mcp/server.ts --format esm --out-dir dist --clean",
  "dev": "next dev",
  "dev:mcp": "tsx src/mcp/server.ts",
  "start": "next start",
  "start:mcp": "node dist/server.js",
  "test": "vitest run",
  "typecheck": "tsc -p tsconfig.mcp.json --noEmit"
}
```

(`bin` stays `"mcp-komoot-gpx": "dist/server.js"` — tsup emits exactly that file.)

- [ ] **Step 3: Implement the MCP server**

Create `src/mcp/server.ts`:

```ts
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { z } from "zod";
import { slugify } from "../core/geo";
import { generateItinerary } from "../core/planner";
import {
  deleteItinerary,
  getItinerary,
  itineraryDataDir,
  listItineraries,
  saveItinerary
} from "../core/store";
import type { SavedItinerary } from "../core/types";

const server = new McpServer({ name: "trace-itinerary-studio", version: "0.2.0" });

server.tool(
  "generate_itinerary",
  "Generate a hiking or running itinerary from a natural-language prompt, save it, and write a GPX file. Uses a free LLM (OpenRouter free tier or local Ollama) for intent and OpenRouteService for routing. Multi-day prompts ('3 days in Mercantour') automatically plan refuge-to-refuge stages.",
  {
    prompt: z
      .string()
      .min(5)
      .describe(
        "Natural-language request, e.g. '12 km trail run loop from Chamonix' or '3 days in Mercantour sleeping in refuges'."
      ),
    activity: z
      .enum(["hiking", "running"])
      .optional()
      .describe("Force the activity instead of letting the model infer it."),
    save: z.boolean().optional().describe("Persist the itinerary in the local store (default true)."),
    outputDir: z.string().optional().describe("Directory for the GPX file. Defaults to ./output.")
  },
  async (input) => {
    try {
      const record = await generateItinerary({ prompt: input.prompt, activity: input.activity });
      const savedTo = input.save === false ? undefined : await saveItinerary(record);
      const gpxPath = await writeGpxFile(record, input.outputDir);
      return jsonResult({ ...summarize(record), gpxPath, savedTo });
    } catch (error) {
      return errorResult(error);
    }
  }
);

server.tool(
  "list_itineraries",
  "List saved itineraries (newest first) with id, name, activity, distance, and elevation gain.",
  {},
  async () => {
    try {
      return jsonResult({ itineraries: await listItineraries(), dataDir: itineraryDataDir() });
    } catch (error) {
      return errorResult(error);
    }
  }
);

server.tool(
  "get_itinerary",
  "Get a saved itinerary's details: stats, day summaries, waypoints, and warnings. Use export_gpx for the GPX file itself.",
  { id: z.string().describe("Itinerary id from list_itineraries or generate_itinerary.") },
  async (input) => {
    try {
      const record = await getItinerary(input.id);
      if (!record) return errorResult(new Error(`No itinerary with id '${input.id}'.`));
      return jsonResult({ ...summarize(record), waypoints: record.waypoints, pointCount: record.points.length });
    } catch (error) {
      return errorResult(error);
    }
  }
);

server.tool(
  "export_gpx",
  "Write a saved itinerary to a GPX file and return the file path.",
  {
    id: z.string().describe("Itinerary id from list_itineraries."),
    outputDir: z.string().optional().describe("Directory for the GPX file. Defaults to ./output.")
  },
  async (input) => {
    try {
      const record = await getItinerary(input.id);
      if (!record) return errorResult(new Error(`No itinerary with id '${input.id}'.`));
      return jsonResult({ gpxPath: await writeGpxFile(record, input.outputDir) });
    } catch (error) {
      return errorResult(error);
    }
  }
);

server.tool(
  "delete_itinerary",
  "Delete a saved itinerary from the local store.",
  { id: z.string().describe("Itinerary id from list_itineraries.") },
  async (input) => {
    try {
      return jsonResult({ deleted: await deleteItinerary(input.id) });
    } catch (error) {
      return errorResult(error);
    }
  }
);

function summarize(record: SavedItinerary) {
  return {
    id: record.id,
    name: record.name,
    activity: record.activity,
    stats: record.stats,
    days: record.days,
    warnings: record.warnings,
    createdAt: record.createdAt
  };
}

async function writeGpxFile(record: SavedItinerary, outputDir?: string): Promise<string> {
  const directory = path.resolve(outputDir ?? "output");
  await mkdir(directory, { recursive: true });
  const filePath = path.join(directory, `${slugify(record.name)}-${record.id.slice(0, 8)}.gpx`);
  await writeFile(filePath, record.gpx, "utf8");
  return filePath;
}

function jsonResult(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

function errorResult(error: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: error instanceof Error ? error.message : String(error)
      }
    ],
    isError: true
  };
}

await server.connect(new StdioServerTransport());
```

- [ ] **Step 4: Write the smoke script**

Create `scripts/mcp-smoke.mjs`:

```js
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const client = new Client({ name: "smoke", version: "0.0.0" });
const transport = new StdioClientTransport({ command: "node", args: ["dist/server.js"] });

await client.connect(transport);
const { tools } = await client.listTools();
const names = tools.map((tool) => tool.name).sort();
const expected = [
  "delete_itinerary",
  "export_gpx",
  "generate_itinerary",
  "get_itinerary",
  "list_itineraries"
];

if (JSON.stringify(names) !== JSON.stringify(expected)) {
  console.error("Unexpected tool list:", names);
  process.exit(1);
}
console.log("MCP smoke OK:", names.join(", "));
await client.close();
```

- [ ] **Step 5: Delete the old server and verify**

```bash
git rm src/server.ts
npm run typecheck
npm run build:mcp
node scripts/mcp-smoke.mjs
```

Expected: typecheck clean; tsup writes `dist/server.js`; smoke prints `MCP smoke OK: delete_itinerary, export_gpx, generate_itinerary, get_itinerary, list_itineraries`.

- [ ] **Step 6: Run the full test suite**

Run: `npx vitest run`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add package.json tsconfig.mcp.json src/mcp/server.ts scripts/mcp-smoke.mjs
git commit -m "feat: replace monolithic MCP server with thin tools over the shared core"
```

---

### Task 10: Web API routes over the core

**Files:**
- Modify: `app/api/itinerary/route.ts` (full rewrite — delete all 631 existing lines)
- Create: `app/api/itinerary/reroute/route.ts`
- Create: `app/api/itineraries/route.ts`
- Create: `app/api/itineraries/[id]/route.ts`

**Interfaces:**
- Consumes: `generateItinerary`, `rebuildItinerary` (planner); `saveItinerary`, `listItineraries`, `getItinerary`, `deleteItinerary` (store); types.
- Produces (consumed by the Task 13 frontend):
  - `POST /api/itinerary` body `{ prompt: string; activity?: "hiking" | "running" }` → `SavedItinerary` JSON, or `{ error }` with status 400/500. Does **not** persist.
  - `POST /api/itinerary/reroute` body `{ name: string; activity: Activity; waypoints: Waypoint[]; prompt?: string }` → `SavedItinerary` JSON (fresh id).
  - `GET /api/itineraries` → `{ itineraries: ItinerarySummary[] }`.
  - `POST /api/itineraries` body: a full `SavedItinerary` → `{ id }` (persists; stamps `updatedAt`).
  - `GET /api/itineraries/<id>` → `SavedItinerary` or 404 `{ error }`.
  - `DELETE /api/itineraries/<id>` → `{ deleted: boolean }`.

- [ ] **Step 1: Rewrite the generate route**

Replace the entire content of `app/api/itinerary/route.ts` with:

```ts
import { NextResponse } from "next/server";
import { generateItinerary } from "../../../src/core/planner";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as {
    prompt?: string;
    activity?: string;
  } | null;

  const prompt = body?.prompt?.trim();
  if (!prompt || prompt.length < 5) {
    return NextResponse.json({ error: "Describe the route you want first." }, { status: 400 });
  }

  const activity =
    body?.activity === "hiking" || body?.activity === "running" ? body.activity : undefined;

  try {
    return NextResponse.json(await generateItinerary({ prompt, activity }));
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not create the itinerary." },
      { status: 500 }
    );
  }
}
```

- [ ] **Step 2: Add the reroute route**

Create `app/api/itinerary/reroute/route.ts`:

```ts
import { NextResponse } from "next/server";
import { rebuildItinerary } from "../../../../src/core/planner";
import type { Activity, Waypoint } from "../../../../src/core/types";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as {
    name?: string;
    activity?: Activity;
    waypoints?: Waypoint[];
    prompt?: string;
  } | null;

  if (!body?.name || !Array.isArray(body.waypoints) || body.waypoints.length < 2) {
    return NextResponse.json(
      { error: "A route name and at least two waypoints are required." },
      { status: 400 }
    );
  }

  try {
    return NextResponse.json(
      await rebuildItinerary({
        name: body.name,
        activity: body.activity === "running" ? "running" : "hiking",
        waypoints: body.waypoints,
        prompt: body.prompt
      })
    );
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not recalculate the route." },
      { status: 500 }
    );
  }
}
```

- [ ] **Step 3: Add the collection route**

Create `app/api/itineraries/route.ts`:

```ts
import { NextResponse } from "next/server";
import { listItineraries, saveItinerary } from "../../../src/core/store";
import type { SavedItinerary } from "../../../src/core/types";

export const runtime = "nodejs";

export async function GET() {
  return NextResponse.json({ itineraries: await listItineraries() });
}

export async function POST(request: Request) {
  const record = (await request.json().catch(() => null)) as SavedItinerary | null;
  if (!record?.id || !record.name || !Array.isArray(record.points) || !record.gpx) {
    return NextResponse.json({ error: "Not a valid itinerary record." }, { status: 400 });
  }

  try {
    await saveItinerary({ ...record, updatedAt: new Date().toISOString() });
    return NextResponse.json({ id: record.id });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not save the itinerary." },
      { status: 500 }
    );
  }
}
```

- [ ] **Step 4: Add the item route**

Create `app/api/itineraries/[id]/route.ts` (Next 16: `params` is a Promise):

```ts
import { NextResponse } from "next/server";
import { deleteItinerary, getItinerary } from "../../../../src/core/store";

export const runtime = "nodejs";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  try {
    const record = await getItinerary(id);
    if (!record) {
      return NextResponse.json({ error: `No itinerary with id '${id}'.` }, { status: 404 });
    }
    return NextResponse.json(record);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not load the itinerary." },
      { status: 500 }
    );
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  try {
    return NextResponse.json({ deleted: await deleteItinerary(id) });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not delete the itinerary." },
      { status: 500 }
    );
  }
}
```

- [ ] **Step 5: Verify typecheck and production build**

```bash
npm run typecheck
npm run build
```

Expected: both clean. (`next build` compiles the API routes against the core — this is the step that proves the extensionless core imports resolve under Next.)

- [ ] **Step 6: Manual smoke (only if `.env.local` has working keys and Ollama or OpenRouter is reachable)**

```bash
npm run dev
```

Then in another shell:

```bash
curl -s -X POST http://localhost:3000/api/itinerary -H 'Content-Type: application/json' -d '{"prompt":"8 km hiking loop from 45.9237,6.8694"}' | head -c 400
```

Expected: JSON starting with `{"id":"...","name":"Hike 8 km loop from..."`. Also `curl -s http://localhost:3000/api/itineraries` → `{"itineraries":[]}`. Skip without keys — the unit suite already covers the logic.

- [ ] **Step 7: Commit**

```bash
git add app/api
git commit -m "feat: rewrite web API on the shared core and add itinerary persistence routes"
```

---

### Task 11: Frontend foundation — design tokens, fonts, layout shell

**Files:**
- Modify: `app/globals.css` (full rewrite — delete all 589 existing lines)
- Modify: `app/layout.tsx`

**Interfaces:**
- Consumes: nothing from other tasks.
- Produces (used by Tasks 12–13): CSS custom properties `--bg`, `--panel`, `--panel-soft`, `--line`, `--text`, `--muted`, `--accent` (emerald, hiking), `--accent-run` (amber, running), `--danger`, `--glass`, `--radius`; utility class `.glass`; Leaflet dark-chrome overrides; marker classes `.waypoint-marker` (+ `.start`, `.finish`, `.highlighted`); font variables `--font-inter`, `--font-sora`.
- The old page still compiles against this CSS (class names it references simply no longer exist — it renders unstyled until Task 13 replaces it). `npm run build` must stay green.

- [ ] **Step 1: Rewrite the global stylesheet**

Replace the entire content of `app/globals.css` with:

```css
@import "tailwindcss";

:root {
  --bg: #0b100e;
  --panel: #121a16;
  --panel-soft: #18231e;
  --line: rgba(255, 255, 255, 0.08);
  --text: #e9f1ec;
  --muted: #8fa39a;
  --accent: #34d399;
  --accent-run: #fbbf24;
  --danger: #f87171;
  --glass: rgba(13, 19, 16, 0.82);
  --shadow: 0 24px 60px rgba(0, 0, 0, 0.45);
  --radius: 16px;
}

html,
body {
  height: 100%;
  margin: 0;
}

body {
  background: var(--bg);
  color: var(--text);
  font-family: var(--font-inter), system-ui, sans-serif;
  font-size: 15px;
  -webkit-font-smoothing: antialiased;
}

h1,
h2,
h3 {
  margin: 0;
  font-family: var(--font-sora), var(--font-inter), sans-serif;
  letter-spacing: -0.01em;
}

p {
  margin: 0;
}

button,
input,
textarea {
  font: inherit;
  color: inherit;
}

* {
  box-sizing: border-box;
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 255, 255, 0.16) transparent;
}

.glass {
  background: var(--glass);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  box-shadow: var(--shadow);
}

/* ---- Leaflet dark chrome ---- */

.leaflet-container {
  background: #202a25;
  font: inherit;
}

.leaflet-control-attribution {
  background: rgba(11, 16, 14, 0.72) !important;
  color: var(--muted) !important;
}

.leaflet-control-attribution a {
  color: var(--muted) !important;
}

.leaflet-bar a {
  background: var(--panel) !important;
  color: var(--text) !important;
  border-color: var(--line) !important;
}

.leaflet-popup-content-wrapper,
.leaflet-popup-tip {
  background: var(--panel);
  color: var(--text);
}

/* ---- Route waypoint markers ---- */

.waypoint-marker {
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 9999px;
  background: var(--panel);
  border: 2px solid var(--accent);
  color: var(--text);
  font-weight: 700;
  font-size: 12px;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.5);
}

.waypoint-marker.start {
  background: var(--accent);
  color: #08110d;
}

.waypoint-marker.finish {
  background: #e9f1ec;
  border-color: #e9f1ec;
  color: #08110d;
}

.waypoint-marker.highlighted {
  border-color: #ffffff;
}

.map-popup-button {
  margin-top: 6px;
  padding: 4px 10px;
  border-radius: 8px;
  border: 1px solid var(--line);
  background: var(--panel-soft);
  color: var(--danger);
  cursor: pointer;
}
```

- [ ] **Step 2: Rewrite the root layout with fonts and new metadata**

Replace the entire content of `app/layout.tsx` with:

```tsx
import type { Metadata } from "next";
import { Inter, Sora } from "next/font/google";
import "leaflet/dist/leaflet.css";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter" });
const sora = Sora({ subsets: ["latin"], variable: "--font-sora" });

export const metadata: Metadata = {
  title: "Trace — AI hiking & running routes",
  description:
    "Describe a hike or a run; get an editable route with elevation profile and GPX export."
};

export default function RootLayout({
  children
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${inter.variable} ${sora.variable}`}>
      <body>{children}</body>
    </html>
  );
}
```

- [ ] **Step 3: Verify the build stays green**

```bash
npm run build
```

Expected: success (the old page renders unstyled — that is expected until Task 13).

- [ ] **Step 4: Commit**

```bash
git add app/globals.css app/layout.tsx
git commit -m "feat: new dark design foundation with Sora/Inter and glass tokens"
```

---

### Task 12: Panel components — elevation chart, sortable waypoint list, saved itineraries

**Files:**
- Create: `components/ElevationChart.tsx`
- Create: `components/WaypointList.tsx`
- Create: `components/SavedItineraries.tsx`

**Interfaces:**
- Consumes: types from `src/core/types`; `haversineKm` from `src/core/geo` (pure math — safe in client components); `@dnd-kit/core`, `@dnd-kit/sortable`, `@dnd-kit/utilities` (already in `package.json`); `.glass` and tokens from Task 11.
- Produces (consumed by Task 13's page):
  - `ElevationChart({ points: TrackPoint[]; activity: Activity; hoverPoint: TrackPoint | null; onHoverPoint: (point: TrackPoint | null) => void })` — default export; renders `null` with fewer than 2 elevation samples.
  - `WaypointList({ waypoints: Waypoint[]; hoveredIndex: number | null; disabled: boolean; onReorder: (waypoints: Waypoint[]) => void; onRemove: (index: number) => void; onHover: (index: number | null) => void })` — default export; drag to reorder (pointer + keyboard sensors); remove disabled when only 2 waypoints remain.
  - `SavedItineraries({ itineraries: ItinerarySummary[]; activeId: string | null; disabled: boolean; onLoad: (id: string) => void; onDelete: (id: string) => void })` — default export.
- This task only adds files; the old page is untouched, so the build stays green.

- [ ] **Step 1: Implement the elevation chart**

Create `components/ElevationChart.tsx`:

```tsx
"use client";

import { useMemo, type MouseEvent } from "react";
import { haversineKm } from "../src/core/geo";
import type { Activity, TrackPoint } from "../src/core/types";

type Sample = { lat: number; lon: number; distanceKm: number; ele: number };

export default function ElevationChart({
  points,
  activity,
  hoverPoint,
  onHoverPoint
}: {
  points: TrackPoint[];
  activity: Activity;
  hoverPoint: TrackPoint | null;
  onHoverPoint: (point: TrackPoint | null) => void;
}) {
  const samples = useMemo(() => buildSamples(points), [points]);
  if (samples.length < 2) return null;

  const width = 640;
  const height = 140;
  const padding = 16;
  const maxDistance = samples[samples.length - 1].distanceKm || 1;
  const minEle = Math.min(...samples.map((sample) => sample.ele));
  const maxEle = Math.max(...samples.map((sample) => sample.ele));
  const range = Math.max(1, maxEle - minEle);
  const color = activity === "running" ? "var(--accent-run)" : "var(--accent)";

  const x = (distanceKm: number) =>
    padding + (distanceKm / maxDistance) * (width - padding * 2);
  const y = (ele: number) =>
    height - padding - ((ele - minEle) / range) * (height - padding * 2);
  const path = samples
    .map(
      (sample, index) =>
        `${index === 0 ? "M" : "L"} ${x(sample.distanceKm).toFixed(2)} ${y(sample.ele).toFixed(2)}`
    )
    .join(" ");

  const active = hoverPoint ? samples[nearestSampleIndex(samples, hoverPoint)] : undefined;

  function handleMove(event: MouseEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const svgX = ((event.clientX - rect.left) / rect.width) * width;
    const ratio = Math.min(1, Math.max(0, (svgX - padding) / (width - padding * 2)));
    const target = ratio * maxDistance;
    let best = 0;
    for (let index = 1; index < samples.length; index += 1) {
      if (
        Math.abs(samples[index].distanceKm - target) <
        Math.abs(samples[best].distanceKm - target)
      ) {
        best = index;
      }
    }
    onHoverPoint(samples[best]);
  }

  return (
    <div className="glass px-4 py-3">
      <div className="mb-1 flex items-baseline justify-between text-xs text-[var(--muted)]">
        <span className="font-semibold uppercase tracking-wider">Elevation</span>
        <span>
          {active
            ? `${active.distanceKm.toFixed(1)} km · ${Math.round(active.ele)} m`
            : `${Math.round(minEle)}–${Math.round(maxEle)} m`}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="block w-full"
        role="img"
        aria-label="Elevation profile"
        onMouseMove={handleMove}
        onMouseLeave={() => onHoverPoint(null)}
      >
        <defs>
          <linearGradient id="elevation-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.35" />
            <stop offset="100%" stopColor={color} stopOpacity="0.02" />
          </linearGradient>
        </defs>
        <path
          d={`${path} L ${(width - padding).toFixed(2)} ${(height - padding).toFixed(2)} L ${padding} ${(height - padding).toFixed(2)} Z`}
          fill="url(#elevation-fill)"
        />
        <path d={path} fill="none" stroke={color} strokeWidth="2.5" strokeLinejoin="round" />
        {active ? (
          <>
            <line
              x1={x(active.distanceKm)}
              x2={x(active.distanceKm)}
              y1={padding}
              y2={height - padding}
              stroke="rgba(255,255,255,0.35)"
              strokeDasharray="3 3"
            />
            <circle
              cx={x(active.distanceKm)}
              cy={y(active.ele)}
              r="4.5"
              fill={color}
              stroke="#0b100e"
              strokeWidth="2"
            />
          </>
        ) : null}
      </svg>
    </div>
  );
}

function buildSamples(points: TrackPoint[]): Sample[] {
  const samples: Sample[] = [];
  let distanceKm = 0;
  for (let index = 0; index < points.length; index += 1) {
    if (index > 0) distanceKm += haversineKm(points[index - 1], points[index]);
    const ele = points[index].ele;
    if (typeof ele === "number") {
      samples.push({ lat: points[index].lat, lon: points[index].lon, distanceKm, ele });
    }
  }
  return samples;
}

function nearestSampleIndex(samples: Sample[], point: TrackPoint): number {
  let best = 0;
  for (let index = 1; index < samples.length; index += 1) {
    const bestDelta =
      Math.abs(samples[best].lat - point.lat) + Math.abs(samples[best].lon - point.lon);
    const delta =
      Math.abs(samples[index].lat - point.lat) + Math.abs(samples[index].lon - point.lon);
    if (delta < bestDelta) best = index;
  }
  return best;
}
```

- [ ] **Step 2: Implement the dnd-kit sortable waypoint list**

Create `components/WaypointList.tsx`:

```tsx
"use client";

import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { Waypoint } from "../src/core/types";

type WaypointListProps = {
  waypoints: Waypoint[];
  hoveredIndex: number | null;
  disabled: boolean;
  onReorder: (waypoints: Waypoint[]) => void;
  onRemove: (index: number) => void;
  onHover: (index: number | null) => void;
};

export default function WaypointList({
  waypoints,
  hoveredIndex,
  disabled,
  onReorder,
  onRemove,
  onHover
}: WaypointListProps) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );
  const ids = waypoints.map(
    (waypoint, index) => `${index}:${waypoint.lat.toFixed(6)}:${waypoint.lon.toFixed(6)}`
  );

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));
    if (from < 0 || to < 0) return;
    onReorder(arrayMove(waypoints, from, to));
  }

  if (waypoints.length === 0) return null;

  return (
    <section>
      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-[var(--muted)]">
        Waypoints
      </h3>
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
        <SortableContext items={ids} strategy={verticalListSortingStrategy} disabled={disabled}>
          <ol className="flex list-none flex-col gap-1.5 p-0">
            {waypoints.map((waypoint, index) => (
              <SortableRow
                key={ids[index]}
                id={ids[index]}
                waypoint={waypoint}
                index={index}
                total={waypoints.length}
                highlighted={hoveredIndex === index}
                disabled={disabled}
                onRemove={onRemove}
                onHover={onHover}
              />
            ))}
          </ol>
        </SortableContext>
      </DndContext>
      <p className="mt-2 text-xs text-[var(--muted)]">
        Drag to reorder. Drag markers on the map to move points; click the map to add one.
      </p>
    </section>
  );
}

function SortableRow({
  id,
  waypoint,
  index,
  total,
  highlighted,
  disabled,
  onRemove,
  onHover
}: {
  id: string;
  waypoint: Waypoint;
  index: number;
  total: number;
  highlighted: boolean;
  disabled: boolean;
  onRemove: (index: number) => void;
  onHover: (index: number | null) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id,
    disabled
  });

  const badge = index === 0 ? "A" : index === total - 1 ? "B" : String(index);
  const badgeClasses =
    index === 0
      ? "bg-[var(--accent)] text-[#08110d]"
      : index === total - 1
        ? "bg-[var(--text)] text-[#08110d]"
        : "bg-[var(--panel-soft)] text-[var(--text)]";

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`flex cursor-grab items-center gap-3 rounded-xl border px-3 py-2 ${
        isDragging ? "z-10 opacity-80" : ""
      } ${
        highlighted
          ? "border-[var(--accent)] bg-[var(--panel-soft)]"
          : "border-[var(--line)] bg-[var(--panel)]"
      }`}
      onMouseEnter={() => onHover(index)}
      onMouseLeave={() => onHover(null)}
      {...attributes}
      {...listeners}
    >
      <span
        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold ${badgeClasses}`}
      >
        {badge}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{waypoint.name}</p>
        <p className="text-xs text-[var(--muted)]">
          {waypoint.lat.toFixed(5)}, {waypoint.lon.toFixed(5)}
        </p>
      </div>
      <button
        type="button"
        aria-label={`Remove ${waypoint.name}`}
        className="rounded-lg px-2 py-1 text-[var(--muted)] hover:text-[var(--danger)] disabled:opacity-30"
        disabled={disabled || total <= 2}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={() => onRemove(index)}
      >
        ×
      </button>
    </li>
  );
}
```

- [ ] **Step 3: Implement the saved itineraries panel**

Create `components/SavedItineraries.tsx`:

```tsx
"use client";

import type { ItinerarySummary } from "../src/core/types";

export default function SavedItineraries({
  itineraries,
  activeId,
  disabled,
  onLoad,
  onDelete
}: {
  itineraries: ItinerarySummary[];
  activeId: string | null;
  disabled: boolean;
  onLoad: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  return (
    <section>
      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-[var(--muted)]">
        Saved itineraries
      </h3>
      {itineraries.length === 0 ? (
        <p className="text-sm text-[var(--muted)]">
          Nothing saved yet. Generate a route, then hit Save.
        </p>
      ) : (
        <ul className="flex list-none flex-col gap-1.5 p-0">
          {itineraries.map((itinerary) => (
            <li
              key={itinerary.id}
              className={`flex items-center gap-3 rounded-xl border px-3 py-2 ${
                itinerary.id === activeId
                  ? "border-[var(--accent)] bg-[var(--panel-soft)]"
                  : "border-[var(--line)] bg-[var(--panel)]"
              }`}
            >
              <button
                type="button"
                className="min-w-0 flex-1 text-left disabled:opacity-50"
                disabled={disabled}
                onClick={() => onLoad(itinerary.id)}
              >
                <p className="truncate text-sm font-medium">{itinerary.name}</p>
                <p className="text-xs text-[var(--muted)]">
                  {itinerary.activity === "running" ? "Run" : "Hike"} ·{" "}
                  {itinerary.distanceKm.toFixed(1)} km
                  {itinerary.elevationGainM !== undefined
                    ? ` · ${Math.round(itinerary.elevationGainM)} m D+`
                    : ""}
                </p>
              </button>
              <button
                type="button"
                aria-label={`Delete ${itinerary.name}`}
                className="rounded-lg px-2 py-1 text-[var(--muted)] hover:text-[var(--danger)] disabled:opacity-30"
                disabled={disabled}
                onClick={() => onDelete(itinerary.id)}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
```

- [ ] **Step 4: Verify build and typecheck**

```bash
npm run typecheck
npm run build
```

Expected: both clean (new components compile; old page untouched).

- [ ] **Step 5: Commit**

```bash
git add components/ElevationChart.tsx components/WaypointList.tsx components/SavedItineraries.tsx
git commit -m "feat: add elevation chart, dnd-kit waypoint list, and saved itineraries panel"
```

---

### Task 13: Map rewrite and page assembly

**Files:**
- Modify: `components/RouteMap.tsx` (full rewrite — delete all 191 existing lines)
- Modify: `app/page.tsx` (full rewrite — delete all 592 existing lines; the old `WaypointEditor`, `ElevationProfile`, `NearbyPlacesList`, and helper functions die here — their replacements shipped in Task 12)

**Interfaces:**
- Consumes: Task 10 API routes; Task 12 components (`ElevationChart`, `WaypointList`, `SavedItineraries`); Task 11 tokens; `slugify`, types from core. The nearby-places list from the old UI is **deliberately dropped** (not in the requirements; Overpass still powers multi-day planning server-side).
- Produces:
  - `RouteMap` default export with props `{ points: TrackPoint[]; waypoints: Waypoint[]; activity: Activity; hoverPoint: TrackPoint | null; hoveredWaypointIndex: number | null; isLoading: boolean; onMapClick: (point: TrackPoint) => void; onWaypointMove: (index: number, point: TrackPoint) => void; onWaypointDelete: (index: number) => void; onWaypointHover: (index: number | null) => void }`.
  - The finished page: prompt + Auto/Hike/Run toggle → generate; stats (distance, D+, D−); day summaries for multi-day; Save + Download GPX; sortable waypoint list; draggable markers; click-map-to-add-point; debounced (600 ms) reroute; elevation chart overlay with bidirectional hover sync; saved itineraries load/delete.

- [ ] **Step 1: Rewrite the map component**

Replace the entire content of `components/RouteMap.tsx` with:

```tsx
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
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>, SRTM | &copy; <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA)'
        url="https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png"
        maxZoom={17}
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
          key={`${index}:${waypoint.lat}:${waypoint.lon}`}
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
```

- [ ] **Step 2: Rewrite the page**

Replace the entire content of `app/page.tsx` with:

```tsx
"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import ElevationChart from "../components/ElevationChart";
import SavedItineraries from "../components/SavedItineraries";
import WaypointList from "../components/WaypointList";
import { slugify } from "../src/core/geo";
import type {
  Activity,
  ItinerarySummary,
  SavedItinerary,
  TrackPoint,
  Waypoint
} from "../src/core/types";

const RouteMap = dynamic(() => import("../components/RouteMap"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full items-center justify-center text-sm text-[var(--muted)]">
      Loading map…
    </div>
  )
});

type LoadingState = "idle" | "generating" | "rerouting" | "saving";
type ActivityChoice = "auto" | Activity;

export default function Home() {
  const [prompt, setPrompt] = useState("");
  const [activityChoice, setActivityChoice] = useState<ActivityChoice>("auto");
  const [current, setCurrent] = useState<SavedItinerary | null>(null);
  const [waypoints, setWaypoints] = useState<Waypoint[]>([]);
  const [saved, setSaved] = useState<ItinerarySummary[]>([]);
  const [savedCurrentId, setSavedCurrentId] = useState<string | null>(null);
  const [hoverPoint, setHoverPoint] = useState<TrackPoint | null>(null);
  const [hoveredWaypointIndex, setHoveredWaypointIndex] = useState<number | null>(null);
  const [loading, setLoading] = useState<LoadingState>("idle");
  const [error, setError] = useState<string | null>(null);
  const rerouteTimer = useRef<number | undefined>(undefined);

  const isBusy = loading !== "idle";

  const refreshSaved = useCallback(async () => {
    try {
      const response = await fetch("/api/itineraries");
      const payload = (await response.json()) as { itineraries?: ItinerarySummary[] };
      setSaved(payload.itineraries ?? []);
    } catch {
      // Listing failures are non-fatal; the panel just keeps its last state.
    }
  }, []);

  useEffect(() => {
    void refreshSaved();
  }, [refreshSaved]);

  useEffect(() => {
    return () => {
      if (rerouteTimer.current !== undefined) window.clearTimeout(rerouteTimer.current);
    };
  }, []);

  function applyItinerary(record: SavedItinerary) {
    setCurrent(record);
    setWaypoints(record.waypoints);
    setHoverPoint(null);
    setHoveredWaypointIndex(null);
  }

  async function handleGenerate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading("generating");
    setError(null);
    try {
      const response = await fetch("/api/itinerary", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt,
          activity: activityChoice === "auto" ? undefined : activityChoice
        })
      });
      const payload = (await response.json()) as SavedItinerary & { error?: string };
      if (!response.ok) throw new Error(payload.error ?? "Could not create the itinerary.");
      applyItinerary(payload);
      setSavedCurrentId(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create the itinerary.");
    } finally {
      setLoading("idle");
    }
  }

  const reroute = useCallback(
    async (nextWaypoints: Waypoint[]) => {
      if (!current || nextWaypoints.length < 2) return;
      setLoading("rerouting");
      setError(null);
      try {
        const response = await fetch("/api/itinerary/reroute", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: current.name,
            activity: current.activity,
            waypoints: nextWaypoints,
            prompt: current.prompt
          })
        });
        const payload = (await response.json()) as SavedItinerary & { error?: string };
        if (!response.ok) throw new Error(payload.error ?? "Could not recalculate the route.");
        applyItinerary(payload);
        setSavedCurrentId(null);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : "Could not recalculate the route.");
      } finally {
        setLoading("idle");
      }
    },
    [current]
  );

  function updateWaypoints(nextWaypoints: Waypoint[]) {
    setWaypoints(nextWaypoints);
    if (rerouteTimer.current !== undefined) window.clearTimeout(rerouteTimer.current);
    rerouteTimer.current = window.setTimeout(() => {
      void reroute(nextWaypoints);
    }, 600);
  }

  function addWaypointFromMap(point: TrackPoint) {
    if (!current) return;
    const insert: Waypoint = { ...point, name: `Point ${waypoints.length + 1}` };
    const nextWaypoints =
      waypoints.length < 2
        ? [...waypoints, insert]
        : [...waypoints.slice(0, -1), insert, waypoints[waypoints.length - 1]];
    updateWaypoints(nextWaypoints);
  }

  function moveWaypoint(index: number, point: TrackPoint) {
    updateWaypoints(
      waypoints.map((waypoint, waypointIndex) =>
        waypointIndex === index
          ? { ...waypoint, lat: point.lat, lon: point.lon, ele: point.ele }
          : waypoint
      )
    );
  }

  function removeWaypoint(index: number) {
    if (waypoints.length <= 2) return;
    updateWaypoints(waypoints.filter((_, waypointIndex) => waypointIndex !== index));
  }

  async function handleSave() {
    if (!current) return;
    setLoading("saving");
    setError(null);
    try {
      const response = await fetch("/api/itineraries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...current, waypoints })
      });
      const payload = (await response.json()) as { id?: string; error?: string };
      if (!response.ok || !payload.id) throw new Error(payload.error ?? "Could not save.");
      setSavedCurrentId(payload.id);
      await refreshSaved();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save.");
    } finally {
      setLoading("idle");
    }
  }

  async function handleLoadSaved(id: string) {
    setError(null);
    try {
      const response = await fetch(`/api/itineraries/${id}`);
      const payload = (await response.json()) as SavedItinerary & { error?: string };
      if (!response.ok) throw new Error(payload.error ?? "Could not load the itinerary.");
      applyItinerary(payload);
      setSavedCurrentId(payload.id);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not load the itinerary.");
    }
  }

  async function handleDeleteSaved(id: string) {
    setError(null);
    try {
      await fetch(`/api/itineraries/${id}`, { method: "DELETE" });
      if (savedCurrentId === id) setSavedCurrentId(null);
      await refreshSaved();
    } catch {
      setError("Could not delete the itinerary.");
    }
  }

  function downloadGpx() {
    if (!current) return;
    const blob = new Blob([current.gpx], { type: "application/gpx+xml" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${slugify(current.name)}.gpx`;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <main className="flex h-screen overflow-hidden">
      <aside className="flex w-[400px] shrink-0 flex-col gap-6 overflow-y-auto border-r border-[var(--line)] bg-[var(--panel)] p-6">
        <header>
          <h1 className="text-2xl font-bold">Trace</h1>
          <p className="mt-1 text-sm text-[var(--muted)]">
            Describe a hike or a run. Get an editable route with elevation and GPX export.
          </p>
        </header>

        <form className="flex flex-col gap-3" onSubmit={handleGenerate}>
          <textarea
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            placeholder="A 12 km trail run loop from Chamonix with a big climb…"
            rows={4}
            className="resize-none rounded-xl border border-[var(--line)] bg-[var(--panel-soft)] px-3 py-2.5 text-sm outline-none placeholder:text-[var(--muted)] focus:border-[var(--accent)]"
          />
          <ActivityToggle value={activityChoice} disabled={isBusy} onChange={setActivityChoice} />
          <button
            type="submit"
            disabled={isBusy || prompt.trim().length < 5}
            className="rounded-xl bg-[var(--accent)] px-4 py-2.5 text-sm font-semibold text-[#08110d] transition hover:brightness-110 disabled:opacity-40"
          >
            {loading === "generating"
              ? "Generating…"
              : loading === "rerouting"
                ? "Rerouting…"
                : "Generate route"}
          </button>
        </form>

        {error ? (
          <p className="rounded-xl border border-[color-mix(in_srgb,var(--danger)_40%,transparent)] bg-[color-mix(in_srgb,var(--danger)_10%,transparent)] px-3 py-2 text-sm text-[var(--danger)]">
            {error}
          </p>
        ) : null}

        {current ? (
          <section className="flex flex-col gap-4">
            <div>
              <h2 className="text-lg font-semibold">{current.name}</h2>
              <p className="text-xs text-[var(--muted)]">
                {current.activity === "running" ? "Run" : "Hike"} · {current.stats.source}
              </p>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <Stat label="Distance" value={`${current.stats.distanceKm.toFixed(1)} km`} />
              <Stat
                label="Gain"
                value={
                  current.stats.elevationGainM !== undefined
                    ? `${Math.round(current.stats.elevationGainM)} m`
                    : "–"
                }
              />
              <Stat
                label="Loss"
                value={
                  current.stats.elevationLossM !== undefined
                    ? `${Math.round(current.stats.elevationLossM)} m`
                    : "–"
                }
              />
            </div>

            {current.days && current.days.length > 0 ? (
              <ul className="flex list-none flex-col gap-1 p-0 text-xs text-[var(--muted)]">
                {current.days.map((day) => (
                  <li key={day.day}>
                    Day {day.day}: {day.fromName} → {day.toName} ({day.distanceKm.toFixed(1)} km
                    {day.elevationGainM !== undefined
                      ? `, ${Math.round(day.elevationGainM)} m D+`
                      : ""}
                    )
                  </li>
                ))}
              </ul>
            ) : null}

            <div className="flex gap-2">
              <button
                type="button"
                onClick={handleSave}
                disabled={isBusy || savedCurrentId === current.id}
                className="flex-1 rounded-xl border border-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--accent)] transition hover:bg-[var(--panel-soft)] disabled:opacity-40"
              >
                {savedCurrentId === current.id ? "Saved ✓" : loading === "saving" ? "Saving…" : "Save"}
              </button>
              <button
                type="button"
                onClick={downloadGpx}
                className="flex-1 rounded-xl border border-[var(--line)] px-4 py-2 text-sm font-semibold transition hover:bg-[var(--panel-soft)]"
              >
                Download GPX
              </button>
            </div>

            {current.warnings.length > 0 ? (
              <ul className="flex list-none flex-col gap-1 p-0 text-xs text-[var(--muted)]">
                {current.warnings.map((warning) => (
                  <li key={warning}>⚠ {warning}</li>
                ))}
              </ul>
            ) : null}

            <WaypointList
              waypoints={waypoints}
              hoveredIndex={hoveredWaypointIndex}
              disabled={isBusy}
              onReorder={updateWaypoints}
              onRemove={removeWaypoint}
              onHover={setHoveredWaypointIndex}
            />
          </section>
        ) : null}

        <SavedItineraries
          itineraries={saved}
          activeId={savedCurrentId}
          disabled={isBusy}
          onLoad={handleLoadSaved}
          onDelete={handleDeleteSaved}
        />
      </aside>

      <section className="relative min-w-0 flex-1">
        <RouteMap
          points={current?.points ?? []}
          waypoints={waypoints}
          activity={current?.activity ?? (activityChoice === "running" ? "running" : "hiking")}
          hoverPoint={hoverPoint}
          hoveredWaypointIndex={hoveredWaypointIndex}
          isLoading={isBusy}
          onMapClick={addWaypointFromMap}
          onWaypointMove={moveWaypoint}
          onWaypointDelete={removeWaypoint}
          onWaypointHover={setHoveredWaypointIndex}
        />
        {current ? (
          <div className="absolute bottom-4 left-4 right-4 z-[1000] md:left-auto md:w-[560px]">
            <ElevationChart
              points={current.points}
              activity={current.activity}
              hoverPoint={hoverPoint}
              onHoverPoint={setHoverPoint}
            />
          </div>
        ) : null}
      </section>
    </main>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-[var(--line)] bg-[var(--panel-soft)] px-3 py-2">
      <p className="text-[10px] font-semibold uppercase tracking-wider text-[var(--muted)]">
        {label}
      </p>
      <p className="text-sm font-bold">{value}</p>
    </div>
  );
}

function ActivityToggle({
  value,
  disabled,
  onChange
}: {
  value: "auto" | Activity;
  disabled: boolean;
  onChange: (value: "auto" | Activity) => void;
}) {
  const options: Array<{ key: "auto" | Activity; label: string }> = [
    { key: "auto", label: "Auto" },
    { key: "hiking", label: "Hike" },
    { key: "running", label: "Run" }
  ];

  return (
    <div className="flex rounded-xl border border-[var(--line)] bg-[var(--panel-soft)] p-1">
      {options.map((option) => (
        <button
          key={option.key}
          type="button"
          disabled={disabled}
          onClick={() => onChange(option.key)}
          className={`flex-1 rounded-lg px-3 py-1.5 text-sm font-medium transition ${
            value === option.key
              ? "bg-[var(--accent)] text-[#08110d]"
              : "text-[var(--muted)] hover:text-[var(--text)]"
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
```

- [ ] **Step 3: Verify typecheck and build**

```bash
npm run typecheck
npm run build
```

Expected: both clean.

- [ ] **Step 4: Manual browser verification (requires `.env.local` keys + a reachable free LLM)**

Run `npm run dev`, open http://localhost:3000, and walk this checklist:

1. Dark sidebar + full-bleed OpenTopoMap render; no unstyled flash.
2. Prompt `8 km hiking loop from 45.9237,6.8694` → route draws in emerald; stats show distance/gain/loss; elevation chart overlay appears.
3. Hovering the chart moves the dot on the map; hovering a waypoint row highlights its marker.
4. Drag a marker → after ~0.6 s the route reroutes and stats update.
5. Drag a row in the waypoint list to reorder → reroute fires; remove button disabled at 2 waypoints.
6. Click the map → a new point is inserted before the finish.
7. Prompt with Run toggle → amber route, `<type>running</type>` in the downloaded GPX.
8. Save → button flips to "Saved ✓", item appears in Saved itineraries; reload the page → still listed; Load restores it; Delete removes it.
9. Download GPX → file named `<slug>.gpx` containing the trace.

Without API keys: verify only item 1 and that generation shows the setup error message.

- [ ] **Step 5: Commit**

```bash
git add components/RouteMap.tsx app/page.tsx
git commit -m "feat: rebuild frontend — dark UI, activity toggle, editable route studio"
```

---

### Task 14: Docs, env template, ignore rules, final verification

**Files:**
- Modify: `README.md` (full rewrite)
- Modify: `.env.example` (full rewrite)
- Modify: `.gitignore` (add `data/`)

**Interfaces:**
- Consumes: everything — this task documents the finished system and runs the whole verification stack.
- Produces: user-facing docs; `data/` ignored so saved itineraries never land in git.

- [ ] **Step 1: Add data/ to .gitignore**

Append to `.gitignore`:

```
data/
```

- [ ] **Step 2: Rewrite the env template**

Replace the entire content of `.env.example` with:

```bash
# Required for routing and geocoding. Free key: https://openrouteservice.org/dev/#/signup
OPENROUTESERVICE_API_KEY=your-openrouteservice-api-key

# Free-LLM prompt interpretation. Set ONE of the two options below.
# Option A (hosted, free tier): https://openrouter.ai/keys
# OPENROUTER_API_KEY=your-openrouter-api-key
# OPENROUTER_MODEL=meta-llama/llama-3.3-70b-instruct:free

# Option B (local): install Ollama and `ollama pull qwen2.5:7b-instruct`
# OLLAMA_BASE_URL=http://127.0.0.1:11434
# OLLAMA_MODEL=qwen2.5:7b-instruct

# Where saved itineraries live (default: ./data/itineraries)
# ITINERARY_DATA_DIR=/absolute/path/to/itineraries
```

- [ ] **Step 3: Rewrite the README**

Replace the entire content of `README.md` with:

```markdown
# Trace — AI hiking & running itineraries

Describe a hike or a run in plain language; get a routed trace on a map with
distance, elevation gain/loss, and an elevation profile. Edit the route by
dragging waypoints on the map or reordering them in the sidebar, save
itineraries, and download them as GPX files (Komoot-compatible). The same
engine is exposed as an MCP server so any agent (Claude, Codex, …) can
generate itineraries too.

Everything runs on free services: OpenRouteService (routing + geocoding),
Overpass/OpenStreetMap (refuges and campsites for multi-day plans), and a free
LLM for prompt understanding — OpenRouter's free tier or a local Ollama model.

## Setup

```bash
npm install
cp .env.example .env.local
```

Edit `.env.local`:

1. `OPENROUTESERVICE_API_KEY` — required. Free key at openrouteservice.org.
2. One free LLM:
   - `OPENROUTER_API_KEY` (free key at openrouter.ai; default model
     `meta-llama/llama-3.3-70b-instruct:free`), **or**
   - a local [Ollama](https://ollama.com) with `ollama pull qwen2.5:7b-instruct`.

Restart the dev server after changing env vars.

## Web app

```bash
npm run dev
```

Open http://localhost:3000. Example prompts:

> A 12 km trail run loop from Chamonix with a big climb
> Hike from Refuge des Merveilles to Refuge de Nice
> 3 days in Mercantour sleeping in refuges

Multi-day prompts plan refuge-to-refuge stages automatically. Saved
itineraries are JSON files in `data/itineraries/`.

## MCP server

```bash
npm run build:mcp
```

Client config:

```json
{
  "mcpServers": {
    "trace": {
      "command": "node",
      "args": ["/absolute/path/to/MCP Komoot/dist/server.js"],
      "env": {
        "OPENROUTESERVICE_API_KEY": "your-key",
        "OPENROUTER_API_KEY": "your-key"
      }
    }
  }
}
```

Tools:

| Tool | Purpose |
|---|---|
| `generate_itinerary` | Prompt → routed itinerary; saves it and writes a GPX file |
| `list_itineraries` | List saved itineraries |
| `get_itinerary` | Stats, day summaries, waypoints for one itinerary |
| `export_gpx` | Write a saved itinerary to a GPX file |
| `delete_itinerary` | Remove a saved itinerary |

## Development

```bash
npm test           # vitest unit suite (no network — external APIs are mocked)
npm run typecheck  # tsc over src/ and tests/
npm run build      # MCP bundle + Next.js production build
node scripts/mcp-smoke.mjs  # stdio smoke check against dist/server.js
```

## Future work

- Push itineraries directly to Garmin Connect / Coros / Strava.
- GPX import and re-editing.
```

- [ ] **Step 4: Full verification stack**

```bash
npm test
npm run typecheck
npm run build
node scripts/mcp-smoke.mjs
```

Expected: all pass. Re-run the Task 13 browser checklist if any frontend file changed since it last ran.

- [ ] **Step 5: Commit**

```bash
git add README.md .env.example .gitignore
git commit -m "docs: rewrite README and env template for Trace"
```

---

## Self-Review (completed during planning)

- **Spec coverage:** prompt→itinerary for hike or run (Tasks 6–7, 13); trace + stats + elevation graph (Tasks 12–13); editable points on map and draggable left-panel list (Tasks 12–13); outdated code deleted (Tasks 9–10, 13 — old server, subprocess bridge, old UI); frontend fully replaced (Tasks 11–13); free model (Task 6); MCP server for any agent (Task 9); save + GPX download (Tasks 3, 10, 13); Garmin/Coros noted as future work (Task 14). No gaps found.
- **Placeholder scan:** every code step contains complete, runnable code; no TBDs.
- **Type consistency:** `SavedItinerary`/`ItinerarySummary`/`RoutedLeg` shapes defined once in Task 1 and used verbatim in Tasks 3–13; `fetchRoute(waypoints, activity, apiKey)` signature consistent across Tasks 4, 7, 8; component prop contracts in Task 12's Interfaces block match Task 13's call sites.
- **Known sequencing note:** Task 7 imports `./multiday` (Task 8). Its own test file mocks that module, so Task 7's single-file test run passes in order; the full suite and typecheck are deferred to Task 8 Step 5 and Task 9 Step 5 respectively. Executors following the plan in order hit no breakage.

## Execution Handoff

Plan complete and saved to `docs/superpowers/plans/2026-08-25-itinerary-studio.md`. Two execution options:

1. **Subagent-Driven (recommended)** — dispatch a fresh subagent per task with review between tasks (REQUIRED SUB-SKILL: superpowers:subagent-driven-development).
2. **Inline Execution** — execute tasks in this session with checkpoints (REQUIRED SUB-SKILL: superpowers:executing-plans).







