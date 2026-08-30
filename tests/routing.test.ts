import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveLocation } from "../src/core/geocode";
import { haversineKm } from "../src/core/geo";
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

  it("does not retry on auth or rate-limit failures", async () => {
    const failure = { ok: false, status: 429, text: async () => "rate limited" };
    const fetchMock = vi.fn().mockResolvedValue(failure);
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      fetchRoute([{ lat: 45.92, lon: 6.87 }], "hiking", "test-key")
    ).rejects.toThrow(/HTTP 429/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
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

describe("buildLoopWaypoints rotation", () => {
  it("moves every generated point when the loop is rotated", () => {
    const start = { lat: 45.9, lon: 6.8 };
    const base = buildLoopWaypoints(start, 12);
    const rotated = buildLoopWaypoints(start, 12, 60);

    expect(rotated).toHaveLength(base.length);
    // Start and finish are pinned; the three generated points must all differ.
    expect(rotated[0]).toEqual(start);
    expect(rotated[4]).toEqual(start);
    for (const index of [1, 2, 3]) {
      expect(rotated[index]).not.toEqual(base[index]);
    }
  });

  it("keeps rotated points the same distance from the start", () => {
    const start = { lat: 45.9, lon: 6.8 };
    const base = buildLoopWaypoints(start, 12);
    const rotated = buildLoopWaypoints(start, 12, 90);
    for (const index of [1, 2, 3]) {
      expect(haversineKm(start, rotated[index])).toBeCloseTo(
        haversineKm(start, base[index]),
        6
      );
    }
  });
});

describe("buildLoopWaypoints radius scale", () => {
  it("scales how far the generated points sit from the start", () => {
    const start = { lat: 45.9, lon: 6.8 };
    const base = buildLoopWaypoints(start, 12);
    const smaller = buildLoopWaypoints(start, 12, 0, 0.5);
    const bigger = buildLoopWaypoints(start, 12, 0, 1.5);

    const spread = (loop: typeof base) => haversineKm(start, loop[1]);
    expect(spread(smaller)).toBeLessThan(spread(base));
    expect(spread(bigger)).toBeGreaterThan(spread(base));
    expect(spread(smaller)).toBeCloseTo(spread(base) * 0.5, 5);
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
