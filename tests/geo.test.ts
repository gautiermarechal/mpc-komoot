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
