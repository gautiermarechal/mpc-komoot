import { afterEach, describe, expect, it, vi } from "vitest";
import { extractJson, interpretPrompt, normalizeIntent } from "../src/core/interpret";

const intentJson = JSON.stringify({
  mode: "single_day",
  activity: "running",
  start: "Chamonix",
  distanceKm: 10,
  loop: true
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("interpretPrompt", () => {
  it("uses OpenRouter when OPENROUTER_API_KEY is set", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: "```json\n" + intentJson + "\n```" } }]
      })
    });
    vi.stubGlobal("fetch", fetchMock);

    const intent = await interpretPrompt("10 km running loop from Chamonix", {
      OPENROUTER_API_KEY: "or-key"
    } as NodeJS.ProcessEnv);

    expect(String(fetchMock.mock.calls[0][0])).toContain("openrouter.ai");
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body.model).toBe("google/gemma-4-31b-it:free");
    expect(intent.activity).toBe("running");
    expect(intent.start).toBe("Chamonix");
    expect(intent.loop).toBe(true);
  });

  it("tries the next free model when one is no longer free", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
        text: async () => '{"error":{"message":"This model is unavailable for free"}}'
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ choices: [{ message: { content: intentJson } }] })
      });
    vi.stubGlobal("fetch", fetchMock);

    const intent = await interpretPrompt("10 km running loop from Chamonix", {
      OPENROUTER_API_KEY: "or-key"
    } as NodeJS.ProcessEnv);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const second = JSON.parse(fetchMock.mock.calls[1][1].body as string);
    expect(second.model).toBe("z-ai/glm-5.2:free");
    expect(intent.activity).toBe("running");
  });

  it("uses only OPENROUTER_MODEL when it is set", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 404, text: async () => "gone" })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ response: intentJson }) });
    vi.stubGlobal("fetch", fetchMock);

    await interpretPrompt("10 km running loop from Chamonix", {
      OPENROUTER_API_KEY: "or-key",
      OPENROUTER_MODEL: "my/pinned-model"
    } as NodeJS.ProcessEnv);

    const first = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(first.model).toBe("my/pinned-model");
    // No fanning out across the defaults: attempt two is already Ollama.
    expect(String(fetchMock.mock.calls[1][0])).toContain("11434");
  });

  it("retries the model list after a transient 429 across every free model", async () => {
    const rateLimited = {
      ok: false,
      status: 429,
      text: async () =>
        '{"error":{"metadata":{"retry_after_seconds":5,"raw":"temporarily rate-limited upstream"}}}'
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(rateLimited)
      .mockResolvedValueOnce(rateLimited)
      .mockResolvedValueOnce(rateLimited)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ choices: [{ message: { content: intentJson } }] })
      });
    vi.stubGlobal("fetch", fetchMock);
    const slept: number[] = [];

    const intent = await interpretPrompt(
      "10 km running loop from Chamonix",
      { OPENROUTER_API_KEY: "or-key" } as NodeJS.ProcessEnv,
      async (ms) => {
        slept.push(ms);
      }
    );

    // Three models throttled, then a second pass that succeeds — no Ollama call.
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(slept).toHaveLength(1);
    expect(slept[0]).toBeGreaterThan(0);
    expect(intent.activity).toBe("running");
  });

  it("does not retry a permanent 404 from a retired model", async () => {
    const gone = {
      ok: false,
      status: 404,
      text: async () => '{"error":{"message":"This model is unavailable for free"}}'
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(gone)
      .mockResolvedValueOnce(gone)
      .mockResolvedValueOnce(gone)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ response: intentJson }) });
    vi.stubGlobal("fetch", fetchMock);
    const slept: number[] = [];

    await interpretPrompt(
      "10 km running loop from Chamonix",
      { OPENROUTER_API_KEY: "or-key" } as NodeJS.ProcessEnv,
      async (ms) => {
        slept.push(ms);
      }
    );

    // One pass over the three models, then straight to Ollama. No waiting.
    expect(slept).toHaveLength(0);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(String(fetchMock.mock.calls[3][0])).toContain("11434");
  });

  it("falls back to Ollama when OpenRouter fails", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 402, text: async () => "quota" })
      .mockResolvedValueOnce({ ok: false, status: 402, text: async () => "quota" })
      .mockResolvedValueOnce({ ok: false, status: 402, text: async () => "quota" })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ response: intentJson }) });
    vi.stubGlobal("fetch", fetchMock);

    const intent = await interpretPrompt("10 km running loop from Chamonix", {
      OPENROUTER_API_KEY: "or-key"
    } as NodeJS.ProcessEnv);

    const lastCall = fetchMock.mock.calls[fetchMock.mock.calls.length - 1];
    expect(String(lastCall[0])).toContain("127.0.0.1:11434");
    expect(intent.activity).toBe("running");
  });

  it("uses Ollama directly when no OpenRouter key is set", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ response: intentJson }) });
    vi.stubGlobal("fetch", fetchMock);

    await interpretPrompt("10 km running loop from Chamonix", {} as NodeJS.ProcessEnv);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain("/api/generate");
  });

  it("throws a setup message when every provider fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("ECONNREFUSED")));

    await expect(
      interpretPrompt("10 km loop", {} as NodeJS.ProcessEnv)
    ).rejects.toThrow(/OPENROUTER_API_KEY|Ollama/);
  });
});

describe("normalizeIntent", () => {
  it("forces multi_day when days or nights are present", () => {
    const intent = normalizeIntent({ mode: "single_day", days: 3 }, "3 days in Mercantour");
    expect(intent.mode).toBe("multi_day");
    expect(intent.days).toBe(3);
  });

  it("defaults activity to hiking and loop to false", () => {
    const intent = normalizeIntent({}, "somewhere nice");
    expect(intent.activity).toBe("hiking");
    expect(intent.loop).toBe(false);
    expect(intent.request).toBe("somewhere nice");
  });

  it("drops invalid values instead of failing", () => {
    const intent = normalizeIntent(
      { distanceKm: -4, lodging: "hotel", difficulty: "extreme", viaPoints: "not-an-array" },
      "prompt"
    );
    expect(intent.distanceKm).toBeUndefined();
    expect(intent.lodging).toBeUndefined();
    expect(intent.difficulty).toBeUndefined();
    expect(intent.viaPoints).toBeUndefined();
  });
});

describe("extractJson", () => {
  it("parses fenced and prefixed JSON", () => {
    expect(extractJson('Here you go:\n```json\n{"a":1}\n```')).toEqual({ a: 1 });
  });

  it("throws when there is no JSON object", () => {
    expect(() => extractJson("sorry, no")).toThrow(/no JSON object/);
  });
});
