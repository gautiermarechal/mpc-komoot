import { NextResponse } from "next/server";
import { generateItinerary } from "../../../src/core/planner";

export const runtime = "nodejs";
export const maxDuration = 60;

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
