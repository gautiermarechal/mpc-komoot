import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import type { ItinerarySummary, SavedItinerary } from "./types";

export function itineraryDataDir(): string {
  if (process.env.ITINERARY_DATA_DIR) return process.env.ITINERARY_DATA_DIR;
  // Serverless hosts ship a read-only filesystem; /tmp is the only writable
  // path, so saved itineraries there live only for the lifetime of the instance.
  if (process.env.VERCEL) return path.join("/tmp", "itineraries");
  return path.join(process.cwd(), "data", "itineraries");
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
