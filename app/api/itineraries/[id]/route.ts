import { NextResponse } from "next/server";
import { deleteItinerary, getItinerary } from "../../../../src/core/store";

export const runtime = "nodejs";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  try {
    const record = await getItinerary(id);
    if (!record) {
      return NextResponse.json({ error: `No itinerary with id '${id}'.` }, { status: 404 });
    }
    return NextResponse.json(record);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not load the itinerary." },
      { status: 500 }
    );
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  try {
    return NextResponse.json({ deleted: await deleteItinerary(id) });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not delete the itinerary." },
      { status: 500 }
    );
  }
}
