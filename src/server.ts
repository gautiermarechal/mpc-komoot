import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

type Coordinate = {
  lat: number;
  lon: number;
};

type RoutePoint = Coordinate & {
  ele?: number;
  name?: string;
};

type RoutePlan = {
  name: string;
  requestedDistanceKm?: number;
  actualDistanceKm?: number;
  ascentM?: number;
  descentM?: number;
  points: RoutePoint[];
  waypoints: RoutePoint[];
  warnings: string[];
  source: "openrouteservice" | "draft";
};

type OutdoorPlace = Coordinate & {
  id: string;
  name: string;
  type: "refuge" | "camping";
  tags: Record<string, string>;
};

type DayPlan = {
  day: number;
  from: OutdoorPlace;
  to: OutdoorPlace;
  distanceKm: number;
  ascentM?: number;
  descentM?: number;
  points: RoutePoint[];
};

type MultiDayPlan = {
  name: string;
  region: string;
  days: DayPlan[];
  waypoints: RoutePoint[];
  candidatePlaces: OutdoorPlace[];
  warnings: string[];
  source: "openrouteservice";
};

type HikingIntent = {
  mode: "single_day" | "multi_day";
  activity: "hiking";
  request: string;
  region?: string;
  start?: string;
  end?: string;
  days?: number;
  nights?: number;
  distanceKm?: number;
  loop: boolean;
  lodging?: "refuge" | "camping" | "either";
  mustVisit?: string;
  difficulty?: "easy" | "moderate" | "hard";
};

const DEFAULT_PROMPT_INTERPRETER_MODEL = "qwen2.5:7b-instruct";

const InterpretHikingPromptInput = z.object({
  request: z
    .string()
    .min(5)
    .describe(
      "Natural-language hiking request to normalize into structured itinerary intent.",
    ),
});

const CreateHikingGpxInput = z.object({
  request: z
    .string()
    .min(5)
    .describe(
      "Natural-language hiking request, for example: '12 km loop hike from Chamonix with viewpoints'.",
    ),
  start: z
    .string()
    .optional()
    .describe(
      "Optional start place name or coordinates as 'lat,lon'. If omitted, the server tries to infer it from the request.",
    ),
  end: z
    .string()
    .optional()
    .describe(
      "Optional end place name or coordinates as 'lat,lon'. Omit for loop hikes.",
    ),
  viaPoints: z
    .array(z.string())
    .optional()
    .describe(
      "Optional intermediate place names or coordinates as 'lat,lon' that the route should pass through.",
    ),
  distanceKm: z
    .number()
    .positive()
    .max(80)
    .optional()
    .describe("Optional target hiking distance in kilometers."),
  routeName: z.string().optional().describe("Optional GPX route name."),
  outputDir: z
    .string()
    .optional()
    .describe(
      "Optional output directory. Defaults to ./output relative to the current working directory.",
    ),
});

const PlanMultiDayHikeInput = z.object({
  request: z
    .string()
    .min(5)
    .describe(
      "Natural-language multi-day hiking request, for example: '3 days 2 nights in Mercantour with refuges'.",
    ),
  region: z
    .string()
    .optional()
    .describe(
      "Optional hiking region. If omitted, the server tries to infer it from the request.",
    ),
  days: z
    .number()
    .int()
    .min(2)
    .max(7)
    .optional()
    .describe("Number of hiking days."),
  nights: z
    .number()
    .int()
    .min(1)
    .max(6)
    .optional()
    .describe("Number of nights."),
  lodging: z
    .enum(["refuge", "camping", "either"])
    .optional()
    .describe("Preferred overnight anchor type. Defaults to either."),
  mustVisit: z
    .string()
    .optional()
    .describe("Optional place that the itinerary should pass through."),
  loop: z
    .boolean()
    .optional()
    .describe("Whether the itinerary should return to its start."),
  routeName: z.string().optional().describe("Optional GPX route name."),
  outputDir: z
    .string()
    .optional()
    .describe(
      "Optional output directory. Defaults to ./output relative to the current working directory.",
    ),
});

const server = new McpServer({
  name: "mcp-komoot-gpx",
  version: "0.1.0",
});

server.tool(
  "interpret_hiking_prompt",
  "Interpret a natural-language hiking request into structured JSON for deterministic route planning.",
  InterpretHikingPromptInput.shape,
  async (input) => {
    const intent = await interpretHikingPrompt(input.request);

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(intent, null, 2),
        },
      ],
    };
  },
);

server.tool(
  "create_hiking_gpx",
  "Create a Komoot-compatible GPX file for a hiking itinerary from a natural-language request.",
  CreateHikingGpxInput.shape,
  async (input) => {
    const parsed = parseHikingRequest(input.request);
    const routeName = input.routeName ?? parsed.name ?? "Hiking itinerary";
    const targetDistanceKm = input.distanceKm ?? parsed.distanceKm ?? 10;
    const startText = input.start ?? parsed.start;
    const endText = input.end ?? parsed.end;
    const viaPointTexts = input.viaPoints ?? [];

    if (!startText) {
      return {
        content: [
          {
            type: "text",
            text: "I need a start location to create the GPX. Include a place name like 'from Chamonix' or coordinates like '45.9237,6.8694'.",
          },
        ],
        isError: true,
      };
    }

    let plan: RoutePlan;
    try {
      plan = await createHikingPlan({
        request: input.request,
        routeName,
        startText,
        endText,
        viaPointTexts,
        targetDistanceKm,
        loop: parsed.loop || !endText,
      });
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Could not create the hiking GPX: ${errorMessage(error)}`,
          },
        ],
        isError: true,
      };
    }

    const outputDir = path.resolve(input.outputDir ?? "output");
    await mkdir(outputDir, { recursive: true });

    const fileName = `${slugify(routeName)}-${timestamp()}.gpx`;
    const filePath = path.join(outputDir, fileName);
    await writeFile(filePath, renderGpx(plan), "utf8");

    const warningText =
      plan.warnings.length > 0
        ? `\n\nWarnings:\n${plan.warnings.map((warning) => `- ${warning}`).join("\n")}`
        : "";
    const stats = [
      plan.actualDistanceKm
        ? `Distance: ${plan.actualDistanceKm.toFixed(1)} km`
        : undefined,
      plan.ascentM !== undefined
        ? `Ascent: ${Math.round(plan.ascentM)} m`
        : undefined,
      plan.descentM !== undefined
        ? `Descent: ${Math.round(plan.descentM)} m`
        : undefined,
      `Source: ${plan.source}`,
    ].filter(Boolean);

    return {
      content: [
        {
          type: "text",
          text: `Created GPX: ${filePath}\n${stats.join("\n")}${warningText}`,
        },
      ],
    };
  },
);

server.tool(
  "plan_multi_day_hike",
  "Plan a multi-day hiking itinerary in a broad region using refuge/camping anchors and create a Komoot-compatible GPX file.",
  PlanMultiDayHikeInput.shape,
  async (input) => {
    const parsed = parseMultiDayRequest(input.request);
    const region = input.region ?? parsed.region;
    const days =
      input.days ??
      parsed.days ??
      ((input.nights ?? parsed.nights)
        ? (input.nights ?? parsed.nights)! + 1
        : 3);
    const lodging = input.lodging ?? parsed.lodging ?? "either";
    const mustVisit = input.mustVisit ?? parsed.mustVisit;
    const loop = input.loop ?? parsed.loop;

    if (!region) {
      return {
        content: [
          {
            type: "text",
            text: "I need a region to plan a multi-day hike. Try a prompt like '3 days 2 nights in Mercantour with refuges'.",
          },
        ],
        isError: true,
      };
    }

    const routeName = input.routeName ?? `${days} day hike in ${region}`;

    let plan: MultiDayPlan;
    try {
      plan = await createMultiDayHikePlan({
        request: input.request,
        region,
        days,
        lodging,
        mustVisit,
        loop,
        routeName,
      });
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Could not plan the multi-day hike: ${errorMessage(error)}`,
          },
        ],
        isError: true,
      };
    }

    const outputDir = path.resolve(input.outputDir ?? "output");
    await mkdir(outputDir, { recursive: true });

    const fileName = `${slugify(routeName)}-${timestamp()}.gpx`;
    const filePath = path.join(outputDir, fileName);
    await writeFile(filePath, renderMultiDayGpx(plan), "utf8");

    const totalDistanceKm = plan.days.reduce(
      (sum, day) => sum + day.distanceKm,
      0,
    );
    const totalAscentM = sumDefined(plan.days.map((day) => day.ascentM));
    const totalDescentM = sumDefined(plan.days.map((day) => day.descentM));
    const dayLines = plan.days.map((day) => {
      const stats = [
        `${day.distanceKm.toFixed(1)} km`,
        day.ascentM !== undefined
          ? `${Math.round(day.ascentM)} m up`
          : undefined,
        day.descentM !== undefined
          ? `${Math.round(day.descentM)} m down`
          : undefined,
      ].filter(Boolean);
      return `Day ${day.day}: ${day.from.name} → ${day.to.name} (${stats.join(", ")})`;
    });
    const warningText =
      plan.warnings.length > 0
        ? `\n\nWarnings:\n${plan.warnings.map((warning) => `- ${warning}`).join("\n")}`
        : "";

    return {
      content: [
        {
          type: "text",
          text:
            [
              `Created GPX: ${filePath}`,
              `Distance: ${totalDistanceKm.toFixed(1)} km`,
              totalAscentM !== undefined
                ? `Ascent: ${Math.round(totalAscentM)} m`
                : undefined,
              totalDescentM !== undefined
                ? `Descent: ${Math.round(totalDescentM)} m`
                : undefined,
              "Source: openrouteservice",
              "",
              `Region: ${plan.region}`,
              `Outdoor places considered: ${plan.candidatePlaces.length}`,
              ...dayLines,
            ]
              .filter((line) => line !== undefined)
              .join("\n") + warningText,
        },
      ],
    };
  },
);

async function createHikingPlan(options: {
  request: string;
  routeName: string;
  startText: string;
  endText?: string;
  viaPointTexts?: string[];
  targetDistanceKm: number;
  loop: boolean;
}): Promise<RoutePlan> {
  const apiKey = process.env.OPENROUTESERVICE_API_KEY;
  const warnings: string[] = [];
  const start = await resolveLocation(options.startText, apiKey, warnings);
  const viaPoints = [];
  for (const viaPointText of options.viaPointTexts ?? []) {
    viaPoints.push(await resolveLocation(viaPointText, apiKey, warnings));
  }
  const end = options.endText
    ? await resolveLocation(options.endText, apiKey, warnings)
    : undefined;

  if (apiKey) {
    try {
      const waypoints = options.loop
        ? buildLoopWaypoints(start, options.targetDistanceKm)
        : [start, ...viaPoints, end ?? start];
      const routed = await fetchOpenRouteServiceRoute(waypoints, apiKey);
      if (routed.usedRadiusMeters) {
        warnings.push(
          `OpenRouteService needed an expanded ${routed.usedRadiusMeters} m snapping radius to find nearby hikable paths.`,
        );
      }
      return {
        name: options.routeName,
        requestedDistanceKm: options.targetDistanceKm,
        actualDistanceKm: routed.distanceKm,
        ascentM: routed.ascentM,
        descentM: routed.descentM,
        points: routed.points,
        waypoints,
        warnings,
        source: "openrouteservice",
      };
    } catch (error) {
      warnings.push(
        `OpenRouteService routing failed, so a draft GPX was created instead: ${errorMessage(error)}`,
      );
    }
  } else {
    warnings.push(
      "OPENROUTESERVICE_API_KEY is not set, so this is a geometric draft rather than a routed hiking trail.",
    );
  }

  const draftWaypoints = options.loop
    ? buildLoopWaypoints(start, options.targetDistanceKm)
    : [start, ...viaPoints, end ?? start];
  return {
    name: options.routeName,
    requestedDistanceKm: options.targetDistanceKm,
    actualDistanceKm: estimatePolylineDistanceKm(draftWaypoints),
    points: draftWaypoints,
    waypoints: draftWaypoints,
    warnings,
    source: "draft",
  };
}

async function interpretHikingPrompt(request: string): Promise<HikingIntent> {
  const deterministicIntent = interpretHikingPromptDeterministically(request);
  const modelIntent = await interpretHikingPromptWithLocalModel(request).catch(
    () => undefined,
  );
  if (modelIntent) return mergeModelIntentWithDeterministicIntent(modelIntent, deterministicIntent, request);
  if (process.env.REQUIRE_LOCAL_LLM === "true") {
    throw new Error(
      "REQUIRE_LOCAL_LLM is true, but the local Ollama interpreter did not return valid JSON.",
    );
  }
  return deterministicIntent;
}

function mergeModelIntentWithDeterministicIntent(
  modelIntent: HikingIntent,
  deterministicIntent: HikingIntent,
  request: string,
): HikingIntent {
  const merged = normalizeHikingIntent(
    {
      ...modelIntent,
      mode: deterministicIntent.mode,
      request,
      region: deterministicIntent.region ?? modelIntent.region,
      start:
        deterministicIntent.start ??
        (deterministicIntent.region && !hasExplicitStart(request)
          ? deterministicIntent.region
          : modelIntent.start),
      end: deterministicIntent.end ?? (hasExplicitEnd(request) ? modelIntent.end : undefined),
      days: deterministicIntent.days ?? modelIntent.days,
      nights: deterministicIntent.nights ?? modelIntent.nights,
      distanceKm: deterministicIntent.distanceKm ?? modelIntent.distanceKm,
      loop: deterministicIntent.loop || modelIntent.loop,
      lodging: deterministicIntent.lodging ?? modelIntent.lodging,
      mustVisit: deterministicIntent.mustVisit ?? modelIntent.mustVisit,
      difficulty: deterministicIntent.difficulty ?? modelIntent.difficulty,
    },
    request,
  );

  return merged;
}

function hasExplicitStart(request: string): boolean {
  return /\b(from|starting\s+(?:from|at|in)|depuis|de)\b/i.test(request);
}

function hasExplicitEnd(request: string): boolean {
  return /\b(to|towards|ending\s+(?:at|in)|vers)\b|\s+[aà]\s+/i.test(
    request,
  );
}

async function interpretHikingPromptWithLocalModel(
  request: string,
): Promise<HikingIntent | undefined> {
  const model = promptInterpreterModel();
  if (!model) return undefined;

  const baseUrl = process.env.OLLAMA_BASE_URL ?? "http://127.0.0.1:11434";
  const response = await fetch(`${baseUrl.replace(/\/$/, "")}/api/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      stream: false,
      format: "json",
      options: {
        temperature: 0,
        top_p: 0.9,
      },
      prompt: [
        "You extract hiking itinerary intent. Return only JSON.",
        "Schema:",
        "{",
        '  "mode": "single_day" | "multi_day",',
        '  "activity": "hiking",',
        '  "request": string,',
        '  "region"?: string,',
        '  "start"?: string,',
        '  "end"?: string,',
        '  "days"?: number,',
        '  "nights"?: number,',
        '  "distanceKm"?: number,',
        '  "loop": boolean,',
        '  "lodging"?: "refuge" | "camping" | "either",',
        '  "mustVisit"?: string,',
        '  "difficulty"?: "easy" | "moderate" | "hard"',
        "}",
        "Rules:",
        "- Do not invent places.",
        "- If a prompt says 'passing in/via/through X in Y', X is mustVisit and Y is region.",
        "- If it has days or nights, mode is multi_day.",
        "- If it asks for a loop/boucle/circular route, loop is true.",
        "- If it asks for car accessible start, find a start from a road accessible by car",
        `Request: ${request}`,
      ].join("\n"),
    }),
  });

  if (!response.ok) return undefined;
  const data = (await response.json()) as { response?: string };
  if (!data.response) return undefined;

  return normalizeHikingIntent(JSON.parse(data.response), request);
}

function promptInterpreterModel(): string | undefined {
  const configuredModel =
    process.env.PROMPT_INTERPRETER_MODEL ?? process.env.OLLAMA_MODEL;
  if (configuredModel?.trim()) return configuredModel.trim();
  if (process.env.DISABLE_LOCAL_LLM === "true") return undefined;
  return DEFAULT_PROMPT_INTERPRETER_MODEL;
}

function interpretHikingPromptDeterministically(request: string): HikingIntent {
  const multi = parseMultiDayRequest(request);
  const single = parseHikingRequest(request);
  const hasDuration =
    (multi.days !== undefined && multi.days >= 2) ||
    (multi.nights !== undefined && multi.nights >= 1);
  const mode: HikingIntent["mode"] = hasDuration ? "multi_day" : "single_day";

  return normalizeHikingIntent(
    {
      mode,
      activity: "hiking",
      request,
      region: multi.region,
      start: single.start,
      end: single.end,
      days: multi.days,
      nights: multi.nights,
      distanceKm: single.distanceKm,
      loop: mode === "multi_day" ? multi.loop : single.loop,
      lodging: multi.lodging,
      mustVisit: multi.mustVisit,
      difficulty: inferDifficulty(request),
    },
    request,
  );
}

function normalizeHikingIntent(value: unknown, request: string): HikingIntent {
  const record =
    typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)
      : {};
  const mode =
    record.mode === "multi_day" || record.mode === "single_day"
      ? record.mode
      : "single_day";
  const days = optionalNumber(record.days);
  const nights = optionalNumber(record.nights);
  const lodging =
    record.lodging === "refuge" ||
    record.lodging === "camping" ||
    record.lodging === "either"
      ? record.lodging
      : undefined;
  const difficulty =
    record.difficulty === "easy" ||
    record.difficulty === "moderate" ||
    record.difficulty === "hard"
      ? record.difficulty
      : undefined;

  const hasMultiDayDuration =
    (days !== undefined && days >= 2) ||
    (nights !== undefined && nights >= 1);

  return {
    mode: hasMultiDayDuration ? "multi_day" : mode === "multi_day" && !hasMultiDayDuration ? "single_day" : mode,
    activity: "hiking",
    request,
    region: optionalString(record.region),
    start: optionalString(record.start),
    end: optionalString(record.end),
    days,
    nights,
    distanceKm: optionalPositiveNumber(record.distanceKm),
    loop: typeof record.loop === "boolean" ? record.loop : false,
    lodging,
    mustVisit: optionalString(record.mustVisit),
    difficulty,
  };
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function optionalNumber(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return value;
}

function optionalPositiveNumber(value: unknown): number | undefined {
  const numberValue = optionalNumber(value);
  return numberValue !== undefined && numberValue > 0 ? numberValue : undefined;
}

function inferDifficulty(
  request: string,
): HikingIntent["difficulty"] | undefined {
  if (/\b(easy|facile|family|familial|gentle)\b/i.test(request)) return "easy";
  if (/\b(hard|difficult|sporty|strenuous|dur|difficile)\b/i.test(request))
    return "hard";
  if (/\b(moderate|mod[eé]r[eé])\b/i.test(request)) return "moderate";
  return undefined;
}

async function createMultiDayHikePlan(options: {
  request: string;
  region: string;
  days: number;
  lodging: "refuge" | "camping" | "either";
  mustVisit?: string;
  loop?: boolean;
  routeName: string;
}): Promise<MultiDayPlan> {
  const apiKey = process.env.OPENROUTESERVICE_API_KEY;
  if (!apiKey) {
    throw new Error(
      "OPENROUTESERVICE_API_KEY is required for multi-day planning.",
    );
  }

  const warnings: string[] = [];
  const regionCenter = await resolveLocation(options.region, apiKey, warnings);
  const mustVisitPlace = options.mustVisit
    ? await resolveOutdoorPlace(options.mustVisit, apiKey, warnings)
    : undefined;
  const candidatePlaces = mergeOutdoorPlaces(
    await findOutdoorPlacesNear(
      mustVisitPlace ?? regionCenter,
      options.lodging,
    ),
    mustVisitPlace ? [mustVisitPlace] : [],
  );
  if (candidatePlaces.length < options.days + 1) {
    throw new Error(
      `Only found ${candidatePlaces.length} refuge/camping anchors near '${options.region}', but ${options.days + 1} are needed for ${options.days} days.`,
    );
  }

  const dayPlans =
    options.loop && mustVisitPlace && options.days === 2
      ? await planTwoDayLoopViaPlace({
          places: candidatePlaces,
          mustVisit: mustVisitPlace,
          apiKey,
          warnings,
        })
      : await selectAndRouteDayPlans({
          places: candidatePlaces,
          center: regionCenter,
          days: options.days,
          apiKey,
          warnings,
          preferredPlace: mustVisitPlace,
        });

  const anchors = [dayPlans[0].from, ...dayPlans.map((day) => day.to)];
  const waypoints = anchors.map((anchor, index) => ({
    lat: anchor.lat,
    lon: anchor.lon,
    name:
      index === 0
        ? `Start: ${anchor.name}`
        : index === anchors.length - 1
          ? `Finish: ${anchor.name}`
          : `Night ${index}: ${anchor.name}`,
  }));

  warnings.push(
    "Multi-day planning uses OpenStreetMap refuge/camping candidates and heuristic scoring. Verify reservations, legality, weather, snow, and local park rules before hiking.",
  );
  if (
    dayPlans.some((day) => day.distanceKm > 20 || (day.ascentM ?? 0) > 1800)
  ) {
    warnings.push(
      "This generated itinerary includes at least one strenuous day. Treat it as a candidate plan and refine the prompt if you want easier stages.",
    );
  }

  return {
    name: options.routeName,
    region: options.region,
    days: dayPlans,
    waypoints,
    candidatePlaces,
    warnings,
    source: "openrouteservice",
  };
}

function parseMultiDayRequest(request: string): {
  region?: string;
  days?: number;
  nights?: number;
  lodging?: "refuge" | "camping" | "either";
  mustVisit?: string;
  loop: boolean;
} {
  const days = numberFromRequest(request, /(\d+)\s*(?:days?|jours?)/i);
  const nights =
    numberFromRequest(request, /(\d+)\s*(?:nights?|nuits?)/i) ??
    wordNumberFromRequest(
      request,
      /\b(one|two|three|four|five|six|seven|une|un|deux|trois|quatre|cinq|six|sept)\s+(?:nights?|nuits?)\b/i,
    );
  const viaAndRegion = parseViaAndRegion(request);
  const region =
    viaAndRegion?.region ??
    firstMatch(request, [
      /\b(?:in|around|near|dans|autour de|vers)\s+([^,.]+?)(?:\s+(?:for|pour|with|avec)\b|[,.]|$)/i,
      /\b(?:hike|hiking|randonn(?:e|é)e?)\s+(?:in|around|near|dans|autour de|vers)\s+([^,.]+?)(?:\s+(?:for|pour|with|avec)\b|[,.]|$)/i,
    ]);
  const mustVisit =
    viaAndRegion?.mustVisit ??
    firstMatch(request, [
      /\b(?:via|through|passing(?: by| through| in)?|passant(?: par)?|en passant par)\s+([^,.]+?)(?:\s+(?:in|dans|around|near|vers)\b|[,.]|$)/i,
    ]);
  const loop = /\b(loop|circular|round trip|back to start|boucle)\b/i.test(
    request,
  );
  const wantsCamping =
    /\b(camp(?:ing)?|bivouac|wild camping|tent|tente)\b/i.test(request);
  const wantsRefuge = /\b(refuge|hut|hutte|shelter|cabane)\b/i.test(request);

  return {
    region,
    days,
    nights,
    lodging:
      wantsCamping && !wantsRefuge
        ? "camping"
        : wantsRefuge && !wantsCamping
          ? "refuge"
          : undefined,
    mustVisit,
    loop,
  };
}

function parseViaAndRegion(
  request: string,
): { mustVisit: string; region: string } | undefined {
  const match = request.match(
    /\b(?:via|through|passing(?: by| through| in)?|passant(?: par)?|en passant par)\s+(.+?)\s+(?:in|dans|around|near|vers)\s+([^,.]+?)(?:\s+(?:for|pour|with|avec)\b|[,.]|$)/i,
  );
  if (!match?.[1] || !match[2]) return undefined;
  return {
    mustVisit: match[1].trim(),
    region: match[2].trim(),
  };
}

function numberFromRequest(
  request: string,
  pattern: RegExp,
): number | undefined {
  const match = request.match(pattern);
  if (!match?.[1]) return undefined;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : undefined;
}

function wordNumberFromRequest(
  request: string,
  pattern: RegExp,
): number | undefined {
  const match = request.match(pattern);
  if (!match?.[1]) return undefined;
  const normalized = match[1].toLowerCase();
  const values: Record<string, number> = {
    one: 1,
    un: 1,
    une: 1,
    two: 2,
    deux: 2,
    three: 3,
    trois: 3,
    four: 4,
    quatre: 4,
    five: 5,
    cinq: 5,
    six: 6,
    seven: 7,
    sept: 7,
  };
  return values[normalized];
}

async function resolveOutdoorPlace(
  text: string,
  apiKey: string,
  warnings: string[],
): Promise<OutdoorPlace> {
  const coordinate = await resolveLocation(text, apiKey, warnings);
  return {
    id: `geocoded:${slugify(text)}`,
    name: text,
    type: /\b(camp|bivouac|tent|tente)\b/i.test(text) ? "camping" : "refuge",
    lat: coordinate.lat,
    lon: coordinate.lon,
    tags: { name: text, source: "geocoded" },
  };
}

function mergeOutdoorPlaces(
  primary: OutdoorPlace[],
  extras: OutdoorPlace[],
): OutdoorPlace[] {
  const byId = new Map<string, OutdoorPlace>();
  for (const place of [...extras, ...primary]) {
    byId.set(place.id, place);
  }
  return [...byId.values()];
}

async function findOutdoorPlacesNear(
  center: Coordinate,
  lodging: "refuge" | "camping" | "either",
): Promise<OutdoorPlace[]> {
  const bbox = boundingBoxAround(center, 0.28);
  const query = `
    [out:json][timeout:20];
    (
      node["tourism"="alpine_hut"](${bbox});
      way["tourism"="alpine_hut"](${bbox});
      relation["tourism"="alpine_hut"](${bbox});
      node["tourism"="wilderness_hut"](${bbox});
      way["tourism"="wilderness_hut"](${bbox});
      relation["tourism"="wilderness_hut"](${bbox});
      node["tourism"="camp_site"](${bbox});
      way["tourism"="camp_site"](${bbox});
      relation["tourism"="camp_site"](${bbox});
      node["amenity"="shelter"](${bbox});
      way["amenity"="shelter"](${bbox});
      relation["amenity"="shelter"](${bbox});
      node["shelter_type"](${bbox});
      way["shelter_type"](${bbox});
      relation["shelter_type"](${bbox});
    );
    out center tags 80;
  `;
  const url = `https://overpass-api.de/api/interpreter?data=${encodeURIComponent(query)}`;
  const response = await fetch(url, {
    headers: {
      Accept: "application/json",
      "User-Agent": "mcp-komoot-gpx/0.1",
    },
  });
  if (!response.ok) {
    throw new Error(
      `Overpass HTTP ${response.status}: ${await response.text()}`,
    );
  }

  const data = (await response.json()) as {
    elements?: Array<{
      type: string;
      id: number;
      lat?: number;
      lon?: number;
      center?: { lat?: number; lon?: number };
      tags?: Record<string, string>;
    }>;
  };

  return (data.elements ?? [])
    .map((element): OutdoorPlace | undefined => {
      const lat = element.lat ?? element.center?.lat;
      const lon = element.lon ?? element.center?.lon;
      if (lat === undefined || lon === undefined) return undefined;

      const tags = element.tags ?? {};
      const type = classifyOutdoorPlace(tags);
      if (lodging !== "either" && type !== lodging) return undefined;
      if (tags.access === "private") return undefined;

      return {
        id: `${element.type}/${element.id}`,
        name:
          tags.name ??
          (type === "refuge"
            ? "Unnamed refuge or shelter"
            : "Unnamed camping candidate"),
        type,
        lat,
        lon,
        tags,
      };
    })
    .filter((place): place is OutdoorPlace => Boolean(place))
    .sort(
      (a, b) =>
        scorePlaceForPlanning(a, center) - scorePlaceForPlanning(b, center),
    )
    .slice(0, 30);
}

async function selectAndRouteDayPlans(options: {
  places: OutdoorPlace[];
  center: Coordinate;
  days: number;
  apiKey: string;
  warnings: string[];
  preferredPlace?: OutdoorPlace;
}): Promise<DayPlan[]> {
  const preferredStart =
    options.preferredPlace ??
    options.places.find((place) => /merveilles/i.test(place.name)) ??
    options.places[0];
  const targetDayDistanceKm = 14;
  const failedStates = new Set<string>();

  const search = async (
    current: OutdoorPlace,
    unused: OutdoorPlace[],
    day: number,
    planned: DayPlan[],
  ): Promise<DayPlan[] | undefined> => {
    if (day > options.days) return planned;

    const stateKey = `${day}:${current.id}:${unused
      .map((place) => place.id)
      .sort()
      .join("|")}`;
    if (failedStates.has(stateKey)) return undefined;

    const previousAnchors = [preferredStart, ...planned.map((plan) => plan.to)];
    const candidates = [...unused]
      .sort((a, b) => {
        const scoreA = scoreNextAnchor(
          current,
          a,
          previousAnchors,
          targetDayDistanceKm,
        );
        const scoreB = scoreNextAnchor(
          current,
          b,
          previousAnchors,
          targetDayDistanceKm,
        );
        return scoreA - scoreB;
      })
      .slice(0, 14);

    const routedCandidates = [];
    for (const candidate of candidates) {
      try {
        const routed = await fetchOpenRouteServiceRoute(
          [current, candidate],
          options.apiKey,
        );
        routedCandidates.push({ candidate, routed });
      } catch {
        // Some OSM anchor points cannot be snapped to the hiking graph; skip them.
      }
    }

    routedCandidates.sort((a, b) => {
      const scoreA = scoreRoutedDay(
        a.routed.distanceKm,
        a.routed.ascentM,
        targetDayDistanceKm,
      );
      const scoreB = scoreRoutedDay(
        b.routed.distanceKm,
        b.routed.ascentM,
        targetDayDistanceKm,
      );
      return scoreA - scoreB;
    });

    for (const option of routedCandidates.slice(0, 8)) {
      const plan: DayPlan = {
        day,
        from: current,
        to: option.candidate,
        distanceKm: option.routed.distanceKm,
        ascentM:
          option.routed.ascentM ??
          estimateElevationGainFromRoute(option.routed.points),
        descentM:
          option.routed.descentM ??
          estimateElevationLossFromRoute(option.routed.points),
        points: option.routed.points,
      };
      const nextUnused = unused.filter(
        (place) => place.id !== option.candidate.id,
      );
      const result = await search(option.candidate, nextUnused, day + 1, [
        ...planned,
        plan,
      ]);
      if (result) {
        if (option.routed.usedRadiusMeters) {
          options.warnings.push(
            `Day ${day} needed an expanded ${option.routed.usedRadiusMeters} m snapping radius.`,
          );
        }
        return result;
      }
    }

    failedStates.add(stateKey);
    return undefined;
  };

  const result = await search(
    preferredStart,
    options.places.filter((place) => place.id !== preferredStart.id),
    1,
    [],
  );

  if (!result) {
    throw new Error(
      `Could not find a routable ${options.days}-day chain from the available refuge/camping anchors.`,
    );
  }

  return result;
}

async function planTwoDayLoopViaPlace(options: {
  places: OutdoorPlace[];
  mustVisit: OutdoorPlace;
  apiKey: string;
  warnings: string[];
}): Promise<DayPlan[]> {
  const starts = options.places
    .filter((place) => place.id !== options.mustVisit.id)
    .sort((a, b) => {
      const distanceA = haversineKm(a, options.mustVisit);
      const distanceB = haversineKm(b, options.mustVisit);
      return Math.abs(distanceA - 9) - Math.abs(distanceB - 9);
    })
    .slice(0, 12);

  const candidates = [];
  for (const start of starts) {
    try {
      const outbound = await fetchOpenRouteServiceRoute(
        [start, options.mustVisit],
        options.apiKey,
      );
      const inbound = await fetchOpenRouteServiceRoute(
        [options.mustVisit, start],
        options.apiKey,
      );
      candidates.push({ start, outbound, inbound });
    } catch {
      // Try the next nearby anchor.
    }
  }

  if (candidates.length === 0) {
    throw new Error(
      `Could not build a routable 2-day loop through ${options.mustVisit.name}.`,
    );
  }

  candidates.sort((a, b) => {
    const scoreA =
      scoreRoutedDay(a.outbound.distanceKm, a.outbound.ascentM, 12) +
      scoreRoutedDay(a.inbound.distanceKm, a.inbound.ascentM, 12);
    const scoreB =
      scoreRoutedDay(b.outbound.distanceKm, b.outbound.ascentM, 12) +
      scoreRoutedDay(b.inbound.distanceKm, b.inbound.ascentM, 12);
    return scoreA - scoreB;
  });

  const selected = candidates[0];
  if (selected.outbound.usedRadiusMeters) {
    options.warnings.push(
      `Day 1 needed an expanded ${selected.outbound.usedRadiusMeters} m snapping radius.`,
    );
  }
  if (selected.inbound.usedRadiusMeters) {
    options.warnings.push(
      `Day 2 needed an expanded ${selected.inbound.usedRadiusMeters} m snapping radius.`,
    );
  }

  return [
    {
      day: 1,
      from: selected.start,
      to: options.mustVisit,
      distanceKm: selected.outbound.distanceKm,
      ascentM:
        selected.outbound.ascentM ??
        estimateElevationGainFromRoute(selected.outbound.points),
      descentM:
        selected.outbound.descentM ??
        estimateElevationLossFromRoute(selected.outbound.points),
      points: selected.outbound.points,
    },
    {
      day: 2,
      from: options.mustVisit,
      to: selected.start,
      distanceKm: selected.inbound.distanceKm,
      ascentM:
        selected.inbound.ascentM ??
        estimateElevationGainFromRoute(selected.inbound.points),
      descentM:
        selected.inbound.descentM ??
        estimateElevationLossFromRoute(selected.inbound.points),
      points: selected.inbound.points,
    },
  ];
}

function scorePlaceForPlanning(
  place: OutdoorPlace,
  center: Coordinate,
): number {
  const refugeBonus = place.type === "refuge" ? -3 : 0;
  const namedBonus = /^Unnamed/.test(place.name) ? 5 : 0;
  return Math.abs(haversineKm(place, center) - 12) + refugeBonus + namedBonus;
}

function scoreNextAnchor(
  current: OutdoorPlace,
  candidate: OutdoorPlace,
  chain: OutdoorPlace[],
  targetDayDistanceKm: number,
): number {
  const distance = haversineKm(current, candidate);
  const tooClosePenalty = distance < 3 ? 50 : 0;
  const tooFarPenalty = distance > 18 ? 20 : 0;
  const repeatDirectionPenalty =
    chain.length >= 2
      ? Math.max(0, 4 - haversineKm(chain[chain.length - 2], candidate)) * 5
      : 0;
  const refugeBonus = candidate.type === "refuge" ? -2 : 0;
  return (
    Math.abs(distance - targetDayDistanceKm) +
    tooClosePenalty +
    tooFarPenalty +
    repeatDirectionPenalty +
    refugeBonus
  );
}

function scoreRoutedDay(
  distanceKm: number,
  ascentM: number | undefined,
  targetDayDistanceKm: number,
): number {
  const tooShortPenalty = distanceKm < 6 ? 30 : 0;
  const tooLongPenalty = distanceKm > 18 ? (distanceKm - 18) * 8 : 0;
  const ascentPenalty =
    ascentM !== undefined && ascentM > 1200 ? (ascentM - 1200) / 45 : 0;
  return (
    Math.abs(distanceKm - targetDayDistanceKm) +
    tooShortPenalty +
    tooLongPenalty +
    ascentPenalty
  );
}

function estimateElevationGainFromRoute(
  points: RoutePoint[],
): number | undefined {
  const elevations = points
    .map((point) => point.ele)
    .filter((ele): ele is number => ele !== undefined);
  if (elevations.length < 2) return undefined;
  let gain = 0;
  for (let index = 1; index < elevations.length; index += 1) {
    gain += Math.max(0, elevations[index] - elevations[index - 1]);
  }
  return gain;
}

function estimateElevationLossFromRoute(
  points: RoutePoint[],
): number | undefined {
  const elevations = points
    .map((point) => point.ele)
    .filter((ele): ele is number => ele !== undefined);
  if (elevations.length < 2) return undefined;
  let loss = 0;
  for (let index = 1; index < elevations.length; index += 1) {
    loss += Math.max(0, elevations[index - 1] - elevations[index]);
  }
  return loss;
}

function boundingBoxAround(center: Coordinate, radiusDegrees: number): string {
  return `${center.lat - radiusDegrees},${center.lon - radiusDegrees},${center.lat + radiusDegrees},${center.lon + radiusDegrees}`;
}

function parseHikingRequest(request: string): {
  distanceKm?: number;
  start?: string;
  end?: string;
  loop: boolean;
  name?: string;
} {
  const distanceMatch = request.match(
    /(\d+(?:[.,]\d+)?)\s*(?:km|kilometers?|kilometres?)/i,
  );
  const distanceKm = distanceMatch
    ? Number(distanceMatch[1].replace(",", "."))
    : undefined;
  const loop = /\b(loop|circular|round trip|back to start|boucle)\b/i.test(
    request,
  );
  const pointToPoint = parsePointToPointRequest(request);
  const start =
    pointToPoint?.start ??
    firstMatch(request, [
      /\bfrom\s+(-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?)/i,
      /\bstarting\s+(?:from|at|in)\s+(-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?)/i,
      /\bfrom\s+([^,.]+?)(?:\s+(?:to|towards|around|near|with|for|and)\b|\s+[aà]\s+|[,.]|$)/i,
      /\b(?:depuis|de)\s+([^,.]+?)(?:\s+(?:to|towards|vers|around|near|with|for|and)\b|\s+[aà]\s+|[,.]|$)/i,
      /\bstarting\s+(?:from|at|in)\s+([^,.]+?)(?:\s+(?:to|towards|around|near|with|for|and)\b|\s+[aà]\s+|[,.]|$)/i,
      /\baround\s+([^,.]+?)(?:\s+(?:with|for|and)\b|[,.]|$)/i,
      /\bin\s+([^,.]+?)(?:\s+(?:with|for|and)\b|[,.]|$)/i,
      /\bdans\s+([^,.]+?)(?:\s+(?:with|for|and|avec|pour)\b|[,.]|$)/i,
    ]);
  const end =
    pointToPoint?.end ??
    firstMatch(request, [
      /\bto\s+(-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?)/i,
      /\bto\s+([^,.]+?)(?:\s+(?:from|with|for|and)\b|[,.]|$)/i,
      /\s+[aà]\s+([^,.]+?)(?:\s+(?:from|with|for|and)\b|[,.]|$)/i,
      /\bvers\s+([^,.]+?)(?:\s+(?:from|with|for|and)\b|[,.]|$)/i,
      /\bending\s+(?:at|in)\s+([^,.]+?)(?:\s+(?:with|for|and)\b|[,.]|$)/i,
    ]);

  const nameParts = ["Hiking"];
  if (distanceKm) nameParts.push(`${distanceKm} km`);
  if (start) nameParts.push(loop ? `loop from ${start}` : `from ${start}`);
  if (start && end && !loop) nameParts.push(`to ${end}`);

  return {
    distanceKm,
    start,
    end: loop ? undefined : end,
    loop,
    name: nameParts.length > 1 ? nameParts.join(" ") : undefined,
  };
}

function parsePointToPointRequest(
  request: string,
): { start: string; end: string } | undefined {
  const match = request.match(
    /\b(?:from|depuis|de)\s+(.+?)\s+(?:to|vers|[aà])\s+([^,.]+?)(?:[,.]|$)/i,
  );
  if (!match?.[1] || !match[2]) return undefined;
  return {
    start: match[1].trim(),
    end: match[2].trim(),
  };
}

function firstMatch(value: string, patterns: RegExp[]): string | undefined {
  for (const pattern of patterns) {
    const match = value.match(pattern);
    if (match?.[1]) return match[1].trim();
  }
  return undefined;
}

async function resolveLocation(
  text: string,
  apiKey: string | undefined,
  warnings: string[],
): Promise<Coordinate> {
  const coordinate = parseCoordinate(text);
  if (coordinate) return coordinate;
  if (!apiKey) {
    throw new Error(
      `Cannot geocode '${text}' without OPENROUTESERVICE_API_KEY. Provide coordinates or set the API key.`,
    );
  }

  const url = new URL("https://api.openrouteservice.org/geocode/search");
  url.searchParams.set("text", text);
  url.searchParams.set("size", "1");

  const response = await fetch(url, {
    headers: {
      Authorization: apiKey,
    },
  });
  if (!response.ok) {
    throw new Error(
      `Geocoding failed for '${text}' with HTTP ${response.status}`,
    );
  }

  const data = (await response.json()) as {
    features?: Array<{
      geometry?: { coordinates?: [number, number] };
      properties?: { label?: string };
    }>;
  };
  const feature = data.features?.[0];
  const coordinates = feature?.geometry?.coordinates;
  if (!coordinates) {
    throw new Error(`No geocoding result found for '${text}'`);
  }
  if (feature.properties?.label) {
    warnings.push(`Resolved '${text}' as '${feature.properties.label}'.`);
  }
  return { lon: coordinates[0], lat: coordinates[1] };
}

async function fetchOpenRouteServiceRoute(
  waypoints: Coordinate[],
  apiKey: string,
): Promise<{
  points: RoutePoint[];
  distanceKm: number;
  ascentM?: number;
  descentM?: number;
  usedRadiusMeters?: number;
}> {
  const attempts = [undefined, 1000, 2500, 5000];
  let lastError: string | undefined;

  for (const radiusMeters of attempts) {
    const response = await fetch(
      "https://api.openrouteservice.org/v2/directions/foot-hiking/geojson",
      {
        method: "POST",
        headers: {
          Authorization: apiKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          coordinates: waypoints.map((point) => [point.lon, point.lat]),
          elevation: true,
          instructions: false,
          ...(radiusMeters
            ? { radiuses: waypoints.map(() => radiusMeters) }
            : {}),
        }),
      },
    );

    if (!response.ok) {
      lastError = `routing HTTP ${response.status}: ${await response.text()}`;
      continue;
    }

    const data = (await response.json()) as {
      features?: Array<{
        geometry?: { coordinates?: Array<[number, number, number?]> };
        properties?: {
          summary?: { distance?: number; ascent?: number; descent?: number };
        };
      }>;
    };
    const feature = data.features?.[0];
    const coordinates = feature?.geometry?.coordinates;
    if (!feature || !coordinates?.length) {
      lastError = "routing response did not include coordinates";
      continue;
    }

    return {
      points: coordinates.map(([lon, lat, ele]) => ({ lon, lat, ele })),
      distanceKm:
        (feature.properties?.summary?.distance ??
          estimatePolylineDistanceKm(
            coordinates.map(([lon, lat]) => ({ lon, lat })),
          )) / 1000,
      ascentM: feature.properties?.summary?.ascent,
      descentM: feature.properties?.summary?.descent,
      usedRadiusMeters: radiusMeters,
    };
  }

  throw new Error(lastError ?? "routing failed");
}

function buildLoopWaypoints(
  start: Coordinate,
  targetDistanceKm: number,
): Coordinate[] {
  const radiusKm = Math.max(0.5, targetDistanceKm / 4.8);
  const bearings = [45, 135, 225];
  return [
    start,
    ...bearings.map((bearing) => destinationPoint(start, radiusKm, bearing)),
    start,
  ];
}

function destinationPoint(
  start: Coordinate,
  distanceKm: number,
  bearingDegrees: number,
): Coordinate {
  const radiusKm = 6371;
  const bearing = toRadians(bearingDegrees);
  const lat1 = toRadians(start.lat);
  const lon1 = toRadians(start.lon);
  const angularDistance = distanceKm / radiusKm;

  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(angularDistance) +
      Math.cos(lat1) * Math.sin(angularDistance) * Math.cos(bearing),
  );
  const lon2 =
    lon1 +
    Math.atan2(
      Math.sin(bearing) * Math.sin(angularDistance) * Math.cos(lat1),
      Math.cos(angularDistance) - Math.sin(lat1) * Math.sin(lat2),
    );

  return { lat: toDegrees(lat2), lon: normalizeLongitude(toDegrees(lon2)) };
}

function estimatePolylineDistanceKm(points: Coordinate[]): number {
  let distance = 0;
  for (let index = 1; index < points.length; index += 1) {
    distance += haversineKm(points[index - 1], points[index]);
  }
  return distance;
}

function classifyOutdoorPlace(
  tags: Record<string, string>,
): OutdoorPlace["type"] {
  if (
    tags.tourism === "camp_site" ||
    tags.camp_site === "basic" ||
    tags.tents === "yes"
  )
    return "camping";
  return "refuge";
}

function haversineKm(a: Coordinate, b: Coordinate): number {
  const radiusKm = 6371;
  const dLat = toRadians(b.lat - a.lat);
  const dLon = toRadians(b.lon - a.lon);
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * radiusKm * Math.asin(Math.sqrt(h));
}

function renderMultiDayGpx(plan: MultiDayPlan): string {
  const now = new Date().toISOString();
  const waypoints = plan.waypoints
    .map((point) => {
      const name = point.name ?? "Waypoint";
      return `  <wpt lat="${point.lat.toFixed(7)}" lon="${point.lon.toFixed(7)}">\n    <name>${escapeXml(name)}</name>\n  </wpt>`;
    })
    .join("\n");
  const tracks = plan.days
    .map((day) => {
      const trackPoints = day.points
        .map((point) => {
          const elevation =
            point.ele !== undefined
              ? `\n        <ele>${escapeXml(point.ele.toFixed(1))}</ele>`
              : "";
          return `      <trkpt lat="${point.lat.toFixed(7)}" lon="${point.lon.toFixed(7)}">${elevation}\n      </trkpt>`;
        })
        .join("\n");

      return `  <trk>
    <name>${escapeXml(`Day ${day.day}: ${day.from.name} to ${day.to.name}`)}</name>
    <type>hiking</type>
    <trkseg>
${trackPoints}
    </trkseg>
  </trk>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="mcp-komoot-gpx" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>${escapeXml(plan.name)}</name>
    <desc>${escapeXml(buildMultiDayDescription(plan))}</desc>
    <time>${now}</time>
  </metadata>
${waypoints}
${tracks}
</gpx>
`;
}

function buildMultiDayDescription(plan: MultiDayPlan): string {
  const totalDistanceKm = plan.days.reduce(
    (sum, day) => sum + day.distanceKm,
    0,
  );
  const totalAscentM = sumDefined(plan.days.map((day) => day.ascentM));
  const parts = [
    "Generated by mcp-komoot-gpx.",
    `${plan.days.length} hiking days in ${plan.region}.`,
    `GPX distance: ${totalDistanceKm.toFixed(1)} km.`,
    totalAscentM !== undefined
      ? `Ascent: ${Math.round(totalAscentM)} m.`
      : undefined,
    "Routed with OpenRouteService foot-hiking profile.",
  ];
  return parts.filter(Boolean).join(" ");
}

function renderGpx(plan: RoutePlan): string {
  const now = new Date().toISOString();
  const trackPoints = plan.points
    .map((point) => {
      const elevation =
        point.ele !== undefined
          ? `\n        <ele>${escapeXml(point.ele.toFixed(1))}</ele>`
          : "";
      return `      <trkpt lat="${point.lat.toFixed(7)}" lon="${point.lon.toFixed(7)}">${elevation}\n      </trkpt>`;
    })
    .join("\n");
  const waypoints = plan.waypoints
    .map((point, index) => {
      const name =
        point.name ??
        (index === 0
          ? "Start"
          : index === plan.waypoints.length - 1
            ? "Finish"
            : `Waypoint ${index}`);
      return `  <wpt lat="${point.lat.toFixed(7)}" lon="${point.lon.toFixed(7)}">\n    <name>${escapeXml(name)}</name>\n  </wpt>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="mcp-komoot-gpx" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>${escapeXml(plan.name)}</name>
    <desc>${escapeXml(buildDescription(plan))}</desc>
    <time>${now}</time>
  </metadata>
${waypoints}
  <trk>
    <name>${escapeXml(plan.name)}</name>
    <type>hiking</type>
    <trkseg>
${trackPoints}
    </trkseg>
  </trk>
</gpx>
`;
}

function buildDescription(plan: RoutePlan): string {
  const parts = [
    "Generated by mcp-komoot-gpx.",
    plan.requestedDistanceKm
      ? `Requested distance: ${plan.requestedDistanceKm.toFixed(1)} km.`
      : undefined,
    plan.actualDistanceKm
      ? `GPX distance: ${plan.actualDistanceKm.toFixed(1)} km.`
      : undefined,
    plan.ascentM !== undefined
      ? `Ascent: ${Math.round(plan.ascentM)} m.`
      : undefined,
    plan.source === "draft"
      ? "Draft route: verify trail suitability before hiking."
      : "Routed with OpenRouteService foot-hiking profile.",
  ];
  return parts.filter(Boolean).join(" ");
}

function sumDefined(values: Array<number | undefined>): number | undefined {
  const definedValues = values.filter(
    (value): value is number => value !== undefined,
  );
  if (definedValues.length === 0) return undefined;
  return definedValues.reduce((sum, value) => sum + value, 0);
}

function parseCoordinate(value: string): Coordinate | undefined {
  const match = value
    .trim()
    .match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  if (!match) return undefined;
  const lat = Number(match[1]);
  const lon = Number(match[2]);
  if (
    Number.isNaN(lat) ||
    Number.isNaN(lon) ||
    Math.abs(lat) > 90 ||
    Math.abs(lon) > 180
  )
    return undefined;
  return { lat, lon };
}

function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "hiking-itinerary"
  );
}

function timestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toRadians(value: number): number {
  return (value * Math.PI) / 180;
}

function toDegrees(value: number): number {
  return (value * 180) / Math.PI;
}

function normalizeLongitude(value: number): number {
  return ((((value + 180) % 360) + 360) % 360) - 180;
}

await server.connect(new StdioServerTransport());
