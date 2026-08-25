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
