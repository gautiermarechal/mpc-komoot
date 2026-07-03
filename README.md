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
