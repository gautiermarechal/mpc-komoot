import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { z } from "zod";
import { slugify } from "../core/geo";
import { generateItinerary } from "../core/planner";
import {
  deleteItinerary,
  getItinerary,
  itineraryDataDir,
  listItineraries,
  saveItinerary
} from "../core/store";
import type { SavedItinerary } from "../core/types";

const runningFromRoot = process.cwd() === path.parse(process.cwd()).root;

function mcpDataDir(): string {
  if (process.env.ITINERARY_DATA_DIR) return process.env.ITINERARY_DATA_DIR;
  if (runningFromRoot) return path.join(os.homedir(), ".trace", "itineraries");
  return itineraryDataDir();
}

function mcpOutputDir(outputDir?: string): string {
  if (outputDir) return path.resolve(outputDir);
  if (runningFromRoot) return path.join(os.homedir(), ".trace", "output");
  return path.resolve("output");
}

const server = new McpServer({ name: "trace-itinerary-studio", version: "0.2.0" });

server.tool(
  "generate_itinerary",
  "Generate a hiking or running itinerary from a natural-language prompt, save it, and write a GPX file. Uses a free LLM (OpenRouter free tier or local Ollama) for intent and OpenRouteService for routing. Multi-day prompts ('3 days in Mercantour') automatically plan refuge-to-refuge stages.",
  {
    prompt: z
      .string()
      .min(5)
      .describe(
        "Natural-language request, e.g. '12 km trail run loop from Chamonix' or '3 days in Mercantour sleeping in refuges'."
      ),
    activity: z
      .enum(["hiking", "running"])
      .optional()
      .describe("Force the activity instead of letting the model infer it."),
    save: z.boolean().optional().describe("Persist the itinerary in the local store (default true)."),
    outputDir: z
      .string()
      .optional()
      .describe(
        "Directory for the GPX file. Absolute path recommended; defaults to ./output (or ~/.trace/output when the server is launched from the filesystem root, as MCP clients do)."
      )
  },
  async (input) => {
    try {
      const record = await generateItinerary({ prompt: input.prompt, activity: input.activity });
      const savedTo = input.save === false ? undefined : await saveItinerary(record, mcpDataDir());
      const gpxPath = await writeGpxFile(record, input.outputDir);
      return jsonResult({ ...summarize(record), gpxPath, savedTo });
    } catch (error) {
      return errorResult(error);
    }
  }
);

server.tool(
  "list_itineraries",
  "List saved itineraries (newest first) with id, name, activity, distance, and elevation gain.",
  {},
  async () => {
    try {
      return jsonResult({ itineraries: await listItineraries(mcpDataDir()), dataDir: mcpDataDir() });
    } catch (error) {
      return errorResult(error);
    }
  }
);

server.tool(
  "get_itinerary",
  "Get a saved itinerary's details: stats, day summaries, waypoints, and warnings. Use export_gpx for the GPX file itself.",
  { id: z.string().describe("Itinerary id from list_itineraries or generate_itinerary.") },
  async (input) => {
    try {
      const record = await getItinerary(input.id, mcpDataDir());
      if (!record) return errorResult(new Error(`No itinerary with id '${input.id}'.`));
      return jsonResult({ ...summarize(record), waypoints: record.waypoints, pointCount: record.points.length });
    } catch (error) {
      return errorResult(error);
    }
  }
);

server.tool(
  "export_gpx",
  "Write a saved itinerary to a GPX file and return the file path.",
  {
    id: z.string().describe("Itinerary id from list_itineraries."),
    outputDir: z
      .string()
      .optional()
      .describe(
        "Directory for the GPX file. Absolute path recommended; defaults to ./output (or ~/.trace/output when the server is launched from the filesystem root, as MCP clients do)."
      )
  },
  async (input) => {
    try {
      const record = await getItinerary(input.id, mcpDataDir());
      if (!record) return errorResult(new Error(`No itinerary with id '${input.id}'.`));
      return jsonResult({ gpxPath: await writeGpxFile(record, input.outputDir) });
    } catch (error) {
      return errorResult(error);
    }
  }
);

server.tool(
  "delete_itinerary",
  "Delete a saved itinerary from the local store.",
  { id: z.string().describe("Itinerary id from list_itineraries.") },
  async (input) => {
    try {
      return jsonResult({ deleted: await deleteItinerary(input.id, mcpDataDir()) });
    } catch (error) {
      return errorResult(error);
    }
  }
);

function summarize(record: SavedItinerary) {
  return {
    id: record.id,
    name: record.name,
    activity: record.activity,
    stats: record.stats,
    days: record.days,
    warnings: record.warnings,
    createdAt: record.createdAt
  };
}

async function writeGpxFile(record: SavedItinerary, outputDir?: string): Promise<string> {
  const directory = mcpOutputDir(outputDir);
  await mkdir(directory, { recursive: true });
  const filePath = path.join(directory, `${slugify(record.name)}-${record.id.slice(0, 8)}.gpx`);
  await writeFile(filePath, record.gpx, "utf8");
  return filePath;
}

function jsonResult(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

function errorResult(error: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: error instanceof Error ? error.message : String(error)
      }
    ],
    isError: true
  };
}

await server.connect(new StdioServerTransport());
