import process from "node:process";
import type { ItineraryIntent } from "./types";

// Free slugs on OpenRouter come and go — a model that is free today can move
// behind the paid tier tomorrow and start answering 404. Try them in order and
// fall through, so one retirement does not take prompt interpretation down.
const DEFAULT_OPENROUTER_MODELS = [
  "google/gemma-4-31b-it:free",
  "z-ai/glm-5.2:free",
  "minimax/minimax-m3:free"
];
const DEFAULT_OLLAMA_MODEL = "qwen2.5:7b-instruct";
const DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434";

const SYSTEM_PROMPT = `You extract itinerary intent for hiking and running routes. Return ONLY a JSON object, no prose.
Schema:
{
  "mode": "single_day" | "multi_day",
  "activity": "hiking" | "running",
  "region"?: string,
  "start"?: string,
  "end"?: string,
  "viaPoints"?: string[],
  "days"?: number,
  "nights"?: number,
  "distanceKm"?: number,
  "loop": boolean,
  "lodging"?: "refuge" | "camping" | "either",
  "mustVisit"?: string,
  "difficulty"?: "easy" | "moderate" | "hard"
}
Rules:
- Do not invent places; only use places mentioned in the request.
- "run", "jog", "trail run", "course", "footing" mean activity "running"; otherwise default to "hiking".
- If the request mentions a number of days or nights, mode is "multi_day".
- "loop", "boucle", "circular", "round trip", "back to start" mean loop true.
- If the request says "passing via/through X in Y", X is mustVisit and Y is region.
- start, end, and viaPoints entries may be place names or "lat,lon" coordinate strings.
- If the start should be reachable by car, choose a road-accessible start.`;

export async function interpretPrompt(
  prompt: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<ItineraryIntent> {
  const failures: string[] = [];

  if (env.OPENROUTER_API_KEY) {
    try {
      return normalizeIntent(await callOpenRouter(prompt, env), prompt);
    } catch (error) {
      failures.push(`OpenRouter: ${errorMessage(error)}`);
    }
  }

  try {
    return normalizeIntent(await callOllama(prompt, env), prompt);
  } catch (error) {
    failures.push(`Ollama: ${errorMessage(error)}`);
  }

  throw new Error(
    "No free LLM interpreter available. Set OPENROUTER_API_KEY (free key at openrouter.ai) " +
      `or run Ollama locally ('ollama pull ${DEFAULT_OLLAMA_MODEL}'). ` +
      `Details: ${failures.join(" | ")}`
  );
}

async function callOpenRouter(prompt: string, env: NodeJS.ProcessEnv): Promise<unknown> {
  // An explicit OPENROUTER_MODEL is a deliberate choice: honour it alone.
  const models = env.OPENROUTER_MODEL
    ? [env.OPENROUTER_MODEL]
    : DEFAULT_OPENROUTER_MODELS;

  const failures: string[] = [];
  for (const model of models) {
    try {
      return await callOpenRouterModel(prompt, env, model);
    } catch (error) {
      failures.push(`${model}: ${errorMessage(error)}`);
    }
  }
  throw new Error(failures.join("; "));
}

async function callOpenRouterModel(
  prompt: string,
  env: NodeJS.ProcessEnv,
  model: string
): Promise<unknown> {
  const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: prompt }
      ]
    })
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${await response.text()}`);
  }
  const data = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new Error("empty completion");
  return extractJson(content);
}

async function callOllama(prompt: string, env: NodeJS.ProcessEnv): Promise<unknown> {
  const baseUrl = (env.OLLAMA_BASE_URL ?? DEFAULT_OLLAMA_BASE_URL).replace(/\/$/, "");
  const response = await fetch(`${baseUrl}/api/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: env.OLLAMA_MODEL ?? DEFAULT_OLLAMA_MODEL,
      stream: false,
      format: "json",
      options: { temperature: 0 },
      prompt: `${SYSTEM_PROMPT}\n\nRequest: ${prompt}`
    })
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${await response.text()}`);
  }
  const data = (await response.json()) as { response?: string };
  if (!data.response) throw new Error("empty response");
  return extractJson(data.response);
}

export function extractJson(text: string): unknown {
  const stripped = text.replace(/```(?:json)?/gi, "");
  const start = stripped.indexOf("{");
  const end = stripped.lastIndexOf("}");
  if (start === -1 || end <= start) {
    throw new Error("no JSON object in model output");
  }
  return JSON.parse(stripped.slice(start, end + 1));
}

export function normalizeIntent(value: unknown, prompt: string): ItineraryIntent {
  const record =
    typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)
      : {};

  const days = optionalNumber(record.days);
  const nights = optionalNumber(record.nights);
  const hasMultiDayDuration =
    (days !== undefined && days >= 2) || (nights !== undefined && nights >= 1);

  return {
    mode: hasMultiDayDuration ? "multi_day" : "single_day",
    activity: record.activity === "running" ? "running" : "hiking",
    request: prompt,
    region: optionalString(record.region),
    start: optionalString(record.start),
    end: optionalString(record.end),
    viaPoints: optionalStringArray(record.viaPoints),
    days,
    nights,
    distanceKm: optionalPositiveNumber(record.distanceKm),
    loop: record.loop === true,
    lodging:
      record.lodging === "refuge" ||
      record.lodging === "camping" ||
      record.lodging === "either"
        ? record.lodging
        : undefined,
    mustVisit: optionalString(record.mustVisit),
    difficulty:
      record.difficulty === "easy" ||
      record.difficulty === "moderate" ||
      record.difficulty === "hard"
        ? record.difficulty
        : undefined
  };
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function optionalStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const entries = value.filter(
    (entry): entry is string => typeof entry === "string" && entry.trim() !== ""
  );
  return entries.length > 0 ? entries.map((entry) => entry.trim()) : undefined;
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function optionalPositiveNumber(value: unknown): number | undefined {
  const parsed = optionalNumber(value);
  return parsed !== undefined && parsed > 0 ? parsed : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
