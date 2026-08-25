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

  it("caps multi-day plans at 7 days", async () => {
    await expect(planMultiDayItinerary(intentFixture({ days: 10 }), env)).rejects.toThrow(
      /capped at 7/
    );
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
