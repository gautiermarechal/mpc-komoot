# Trace — AI hiking & running itineraries

Describe a hike or a run in plain language; get a routed trace on a map with
distance, elevation gain/loss, and an elevation profile. Edit the route by
dragging waypoints on the map or reordering them in the sidebar, save
itineraries, and download them as GPX files (Komoot-compatible). The same
engine is exposed as an MCP server so any agent (Claude, Codex, …) can
generate itineraries too.

Everything runs on free services: OpenRouteService (routing + geocoding),
Overpass/OpenStreetMap (refuges and campsites for multi-day plans), and a free
LLM for prompt understanding — OpenRouter's free tier or a local Ollama model.

## Setup

```bash
npm install
cp .env.example .env.local
```

Edit `.env.local`:

1. `OPENROUTESERVICE_API_KEY` — required. Free key at openrouteservice.org.
2. One free LLM:
   - `OPENROUTER_API_KEY` (free key at openrouter.ai). Free slugs get retired,
     so several are tried in order; set `OPENROUTER_MODEL` to pin one instead.
     **or**
   - a local [Ollama](https://ollama.com) with `ollama pull qwen2.5:7b-instruct`.
3. `NEXT_PUBLIC_MAPBOX_TOKEN` — optional. A free public token gives a nicer
   trail-and-terrain basemap; unset falls back to OpenTopoMap tiles.
4. `ADMIN_USERNAME` / `ADMIN_PASSWORD` — optional. Set both to gate the whole
   app behind a Basic Auth prompt (worth doing before deploying somewhere
   public, since a visitor otherwise spends your API quota). Leave unset for
   open access.

Restart the dev server after changing env vars.

## Web app

```bash
npm run dev
```

Open http://localhost:3000. Example prompts:

> A 12 km trail run loop from Chamonix with a big climb
> Hike from Refuge des Merveilles to Refuge de Nice
> 3 days in Mercantour sleeping in refuges

Multi-day prompts plan refuge-to-refuge stages automatically. Saved
itineraries are JSON files in `data/itineraries/`.

## MCP server

```bash
npm run build:mcp
```

Client config:

```json
{
  "mcpServers": {
    "trace": {
      "command": "node",
      "args": ["/absolute/path/to/MCP Komoot/dist/server.js"],
      "env": {
        "OPENROUTESERVICE_API_KEY": "your-key",
        "OPENROUTER_API_KEY": "your-key",
        "ITINERARY_DATA_DIR": "/absolute/path/to/MCP Komoot/data/itineraries"
      }
    }
  }
}
```

Set ITINERARY_DATA_DIR if you want agents to share the web app's saved itineraries; without it, a server launched by an MCP client stores under ~/.trace/. Pass absolute outputDir values to the tools.

Tools:

| Tool | Purpose |
|---|---|
| `generate_itinerary` | Prompt → routed itinerary; saves it and writes a GPX file |
| `list_itineraries` | List saved itineraries |
| `get_itinerary` | Stats, day summaries, waypoints for one itinerary |
| `export_gpx` | Write a saved itinerary to a GPX file |
| `delete_itinerary` | Remove a saved itinerary |

## Development

```bash
npm test           # vitest unit suite (no network — external APIs are mocked)
npm run typecheck  # tsc over src/ and tests/
npm run build      # MCP bundle + Next.js production build
node scripts/mcp-smoke.mjs  # stdio smoke check against dist/server.js
```

## Deploy the web app

Vercel is the shortest path — it detects Next.js and needs no config file.

```bash
npm i -g vercel
vercel login
vercel --prod
```

Or import the GitHub repo at [vercel.com/new](https://vercel.com/new) and let every
push to `main` deploy itself.

Set `OPENROUTESERVICE_API_KEY` in the project's environment variables (plus
`OPENROUTER_API_KEY` / `OPENROUTER_MODEL` if you want LLM prompt interpretation —
Ollama is not reachable from a serverless function). Nothing else is required:
on Vercel the itinerary store falls back to `/tmp/itineraries`.

That fallback is **ephemeral** — saved itineraries survive within one warm
instance and disappear on a cold start, and separate instances do not see each
other's routes. For durable saves, either point `ITINERARY_DATA_DIR` at a mounted
volume on a host that has one (Render, Fly.io, a plain VPS running `npm start`),
or move `src/core/store.ts` onto a database or object store.

## Future work

- Push itineraries directly to Garmin Connect / Coros / Strava.
- GPX import and re-editing.
