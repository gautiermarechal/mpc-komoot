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
