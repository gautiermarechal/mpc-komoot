# MCP Komoot GPX

MCP server that creates hiking GPX files from natural-language itinerary requests.

The first version focuses on a safe Komoot workflow:

1. The user describes the hike they want.
2. The MCP server creates a GPX file.
3. The user imports that GPX into Komoot.

Direct Komoot account writes are intentionally out of scope for now.

## Setup

```bash
npm install
npm run build
```

For real hiking routes, set an OpenRouteService key:

```bash
export OPENROUTESERVICE_API_KEY="your-key"
```

Or create a local env file:

```bash
cp .env.example .env.local
```

Then edit `.env.local`:

```bash
OPENROUTESERVICE_API_KEY="your-key"
```

Restart `npm run dev` after changing the key. Next.js only loads environment variables when the dev server starts.

Without an API key, the server can still create GPX drafts from explicit coordinates, but they are simple geometric drafts rather than routed hiking paths.

## Optional Local AI

The server includes an `interpret_hiking_prompt` tool that normalizes messy natural-language prompts into structured JSON before routing.

By default, it tries a local Ollama prompt interpreter first, then falls back to deterministic parsing if Ollama is unavailable or returns invalid JSON. The default interpreter model is `qwen2.5:7b-instruct`, which is a better fit for compact structured intent extraction than a general chat model.

```bash
PROMPT_INTERPRETER_MODEL="qwen2.5:7b-instruct"
OLLAMA_BASE_URL="http://127.0.0.1:11434"
```

`OLLAMA_MODEL` is still supported as a backwards-compatible alias. To disable local LLM interpretation entirely, set:

```bash
DISABLE_LOCAL_LLM="true"
```

The model is only used to interpret intent. Geocoding, routing, refuge/camping lookup, scoring, and GPX generation remain deterministic.

To require the local model and disable deterministic fallback, set:

```bash
REQUIRE_LOCAL_LLM="true"
```

In that mode, route generation fails if Ollama is not running or does not return valid intent JSON.

## Run

```bash
npm run start
```

## MCP Client Config

Example:

```json
{
  "mcpServers": {
    "komoot-gpx": {
      "command": "node",
      "args": ["/absolute/path/to/MCP Komoot/dist/server.js"],
      "env": {
        "OPENROUTESERVICE_API_KEY": "your-key"
      }
    }
  }
}
```

## Tool

### `interpret_hiking_prompt`

Normalizes a hiking prompt into structured JSON.

Example:

> Create a 2 days one night loop passing in refuge des merveilles in Mercantour

Returns intent like:

```json
{
  "mode": "multi_day",
  "activity": "hiking",
  "region": "Mercantour",
  "days": 2,
  "nights": 1,
  "loop": true,
  "lodging": "refuge",
  "mustVisit": "refuge des merveilles"
}
```

### `create_hiking_gpx`

Creates a GPX file for a hiking itinerary.

Input fields:

- `request`: Natural-language hiking request.
- `start`: Optional start place or `lat,lon`.
- `end`: Optional end place or `lat,lon`.
- `distanceKm`: Optional target distance.
- `routeName`: Optional GPX title.
- `outputDir`: Optional output directory.

Example request:

> Create a 12 km loop hike from Chamonix with moderate elevation and nice viewpoints.

### `plan_multi_day_hike`

Creates a multi-day hiking GPX from a broad regional prompt.

Input fields:

- `request`: Natural-language multi-day request.
- `region`: Optional region override.
- `days`: Optional number of hiking days.
- `nights`: Optional number of nights.
- `lodging`: Optional `refuge`, `camping`, or `either`.
- `routeName`: Optional GPX title.
- `outputDir`: Optional output directory.

Example request:

> I need to hike in Mercantour for 3 days 2 nights

The planner finds OpenStreetMap refuge, shelter, hut, campsite, and bivouac-style anchors around the region, routes day-by-day with OpenRouteService, and writes one GPX with one track per day.
