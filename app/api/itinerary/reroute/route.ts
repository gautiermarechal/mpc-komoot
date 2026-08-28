import { NextResponse } from "next/server";
import { rebuildItinerary } from "../../../../src/core/planner";
import type { Activity, Waypoint } from "../../../../src/core/types";

export const runtime = "nodejs";
export const maxDuration = 60;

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
