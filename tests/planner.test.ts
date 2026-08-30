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
import { RoutingError, fetchRoute } from "../src/core/routing";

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

  it("rotates a generated loop when a waypoint is not routable", async () => {
    // Reproduces Chamonix: one bearing point sits in terrain with no foot path
    // within the widest snapping radius, so ORS 404s on the whole request.
    vi.mocked(fetchRoute)
      .mockReset()
      .mockRejectedValueOnce(
        new RoutingError(
          "routing HTTP 404: Could not find routable point within a radius of 5000.0 meters",
          404
        )
      )
      .mockResolvedValue(leg);

    const result = await generateItinerary({ prompt: "8 km loop from Chamonix", env });

    expect(vi.mocked(fetchRoute)).toHaveBeenCalledTimes(2);
    const first = vi.mocked(fetchRoute).mock.calls[0][0];
    const second = vi.mocked(fetchRoute).mock.calls[1][0];
    expect(second).toHaveLength(first.length);
    // Same start/finish, genuinely different generated points.
    expect(second[0]).toEqual(first[0]);
    expect(second[1]).not.toEqual(first[1]);
    expect(result.warnings?.some((w) => /rotat/i.test(w))).toBe(true);
  });

  it("gives up with the routing error when every rotation is unroutable", async () => {
    vi.mocked(fetchRoute)
      .mockReset()
      .mockRejectedValue(new RoutingError("routing HTTP 404: no routable point", 404));

    await expect(
      generateItinerary({ prompt: "8 km loop from Chamonix", env })
    ).rejects.toThrow(/routable/);
  });

  it("does not rotate when the waypoints came from the user", async () => {
    vi.mocked(interpretPrompt).mockResolvedValue(
      intentFixture({ loop: true, viaPoints: ["Le Brevent"] })
    );
    vi.mocked(fetchRoute)
      .mockReset()
      .mockRejectedValue(new RoutingError("routing HTTP 404: no routable point", 404));

    await expect(
      generateItinerary({ prompt: "loop via Le Brevent", env })
    ).rejects.toThrow(/routable/);
    // User-chosen via points are meaningful; retrying different geometry would
    // silently route somewhere they did not ask for.
    expect(vi.mocked(fetchRoute)).toHaveBeenCalledTimes(1);
  });

  it("shrinks the loop and re-routes when the first shape overshoots the target", async () => {
    // Trails wind, so the geometric radius overshoots badly in practice.
    vi.mocked(fetchRoute)
      .mockReset()
      .mockResolvedValueOnce({ ...leg, distanceKm: 16 })
      .mockResolvedValueOnce({ ...leg, distanceKm: 8.2 });

    const result = await generateItinerary({ prompt: "8 km loop from Chamonix", env });

    expect(vi.mocked(fetchRoute)).toHaveBeenCalledTimes(2);
    const first = vi.mocked(fetchRoute).mock.calls[0][0];
    const second = vi.mocked(fetchRoute).mock.calls[1][0];
    const spread = (c: typeof first) =>
      Math.hypot(c[1].lat - c[0].lat, c[1].lon - c[0].lon);
    expect(spread(second)).toBeLessThan(spread(first));
    expect(result.stats.distanceKm).toBe(8.2);
  });

  it("keeps the closest attempt when no shape lands inside the tolerance", async () => {
    vi.mocked(fetchRoute)
      .mockReset()
      .mockResolvedValue({ ...leg, distanceKm: 30 })
      .mockResolvedValueOnce({ ...leg, distanceKm: 30 })
      .mockResolvedValueOnce({ ...leg, distanceKm: 11 })
      .mockResolvedValueOnce({ ...leg, distanceKm: 25 });

    const result = await generateItinerary({ prompt: "8 km loop from Chamonix", env });

    // 11 km is the nearest of the attempts to the 8 km target.
    expect(result.stats.distanceKm).toBe(11);
  });

  it("tries another rotation when the distance is fine but snapping is far", async () => {
    // Chamonix: the shape routes, but ORS had to drag a point 5 km to a path.
    vi.mocked(fetchRoute)
      .mockReset()
      .mockResolvedValueOnce({ ...leg, distanceKm: 8.1, usedRadiusMeters: 5000 })
      .mockResolvedValueOnce({ ...leg, distanceKm: 8.1 });

    const result = await generateItinerary({ prompt: "8 km loop from Chamonix", env });

    expect(vi.mocked(fetchRoute)).toHaveBeenCalledTimes(2);
    expect(result.warnings?.some((w) => /snapping radius/i.test(w))).toBe(false);
  });

  it("shrinks far enough when the first shape is wildly too long", async () => {
    // Grindelwald: routing around a massif returned 150 km for a 20 km ask, so
    // the correction has to be able to drop the radius by an order of magnitude.
    vi.mocked(interpretPrompt).mockResolvedValue(
      intentFixture({ distanceKm: 20, activity: "hiking" })
    );
    vi.mocked(fetchRoute)
      .mockReset()
      .mockResolvedValueOnce({ ...leg, distanceKm: 150 })
      .mockResolvedValueOnce({ ...leg, distanceKm: 21 });

    const result = await generateItinerary({ prompt: "20 km loop from Grindelwald", env });

    const first = vi.mocked(fetchRoute).mock.calls[0][0];
    const second = vi.mocked(fetchRoute).mock.calls[1][0];
    const spread = (c: typeof first) =>
      Math.hypot(c[1].lat - c[0].lat, c[1].lon - c[0].lon);
    // 20/150 is a 0.13 correction; a 0.25 floor would stop well short.
    expect(spread(second)).toBeLessThan(spread(first) * 0.18);
    expect(result.stats.distanceKm).toBe(21);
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

  it("does not warn when the routed loop is close to the requested distance", async () => {
    const result = await generateItinerary({ prompt: "8 km running loop from Chamonix", env });
    expect(result.warnings.join(" ")).not.toMatch(/against the requested/);
  });

  it("warns when the routed loop distance deviates sharply from the request", async () => {
    vi.mocked(fetchRoute).mockResolvedValue({ ...leg, distanceKm: 16.6 });
    const result = await generateItinerary({ prompt: "8 km running loop from Chamonix", env });
    expect(result.warnings.join(" ")).toMatch(/16.6 km against the requested 8 km/);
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
