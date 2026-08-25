# Itinerary Studio — Spec

**Date:** 2026-08-25
**Repo:** MCP Komoot (working title; app name: **Trace**)

## What the user asked for (verbatim requirements)

1. A user writes a prompt to generate an itinerary for a **hike or a run**.
2. The trace appears on a map with **elevation gain, kilometers, and an elevation graph**.
3. The user can **modify the points on the map** or from a **list of points in the left panel**, where each point is **draggable** (reorderable).
4. Delete existing code that is completely outdated; keep what is useful.
5. **Change the frontend completely** ("because it's ugly").
6. Prompt interpretation must use a **free model**.
7. Provide an **MCP server** so users can generate itineraries from Claude, Codex, or any other agent.
8. The user can **save itineraries** and **download them as GPX** files.
9. Future (out of scope now): send itineraries directly to Garmin, Coros, etc.

## Decisions made during planning

- **Architecture problem being fixed:** the current Next.js API route spawns the MCP
  server as a subprocess per request and regex-parses its human-readable text output.
  ~500 lines (ORS routing, GPX rendering, elevation math, Overpass queries) are
  duplicated between `src/server.ts` and `app/api/itinerary/route.ts`. Fix: extract a
  shared core library in `src/core/`; the MCP server and the Next.js API both import it
  directly.
- **Free LLM:** prompt interpretation is mandatory (no deterministic regex fallback —
  that code gets deleted). Two free providers, tried in order:
  1. **OpenRouter free tier** if `OPENROUTER_API_KEY` is set (default model
     `meta-llama/llama-3.3-70b-instruct:free`, overridable via `OPENROUTER_MODEL`).
  2. **Local Ollama** (default model `qwen2.5:7b-instruct`, overridable via
     `OLLAMA_MODEL`; base URL `OLLAMA_BASE_URL`, default `http://127.0.0.1:11434`).
  If neither works, generation fails with a clear setup message.
- **Running support:** activity `"hiking" | "running"`. ORS profile `foot-hiking` for
  hikes, `foot-walking` for runs. The LLM detects activity from the prompt; the UI has
  an Auto / Hike / Run toggle that can override it. Multi-day planning stays
  hiking-only.
- **Routing stays OpenRouteService** (free API key) + **Overpass** for refuge/camping
  anchors. The no-API-key "geometric draft" mode is deleted: `OPENROUTESERVICE_API_KEY`
  is required for generation.
- **Persistence:** file-based store — one JSON file per itinerary (metadata + points +
  waypoints + GPX string) in `data/itineraries/` (overridable via
  `ITINERARY_DATA_DIR`). No database. Shared by web and MCP.
- **Web save/download:** generation does not auto-save; a Save button persists, a
  Download button produces the `.gpx` client-side (Blob). Saved itineraries are listed,
  loadable, and deletable in the left panel.
- **MCP tools:** `generate_itinerary` (auto-saves + writes a `.gpx` to an output dir),
  `list_itineraries`, `get_itinerary`, `export_gpx`, `delete_itinerary`. Old tools
  (`interpret_hiking_prompt`, `create_hiking_gpx`, `plan_multi_day_hike`) are replaced;
  multi-day planning happens automatically inside `generate_itinerary` when the prompt
  asks for multiple days.
- **Frontend redesign ("Trace"):** dark "alpine night" theme, Sora (headings) + Inter
  (body) via `next/font`, fixed 400px left panel + full-bleed map (OpenTopoMap tiles),
  glass elevation-chart overlay on the map, dnd-kit sortable waypoint list (the
  `@dnd-kit/*` deps are already installed but unused), draggable map markers,
  activity-colored route (emerald hike / amber run).
- **Build tooling:** MCP server bundled with `tsup` (replaces the `tsc` emit build);
  `tsconfig.mcp.json` becomes a typecheck-only config with bundler resolution so core
  modules use extensionless imports that work in Next, tsx, tsup, and vitest alike.
  Tests use **vitest** (new dev dependency).
- **Deleted:** `src/server.ts` (replaced by `src/mcp/server.ts` + core), the entire body
  of `app/api/itinerary/route.ts` (rewritten), the old `app/page.tsx`,
  `components/RouteMap.tsx` internals, and `app/globals.css` design.

## Non-goals (this iteration)

- Garmin / Coros / Strava upload integrations (noted in README as future work).
- User accounts, auth, multi-user storage.
- GPX import.
- Turn-by-turn directions, surface types, POI enrichment beyond refuges/camping.
