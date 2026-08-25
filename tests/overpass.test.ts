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
