import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.BACKEND_API_KEY = "backend-secret";
  process.env.BACKEND_API_BASE_URL = "http://backend.test";
});

import { answer, ANSWER_LIMITS } from "@/lib/assistant/answer";
import { SYSTEM_PROMPT } from "@/lib/assistant/prompt";
import type { AssistantEvent, ChatMessage } from "@/lib/assistant/protocol";
import { envelope, failure, fakeServices, question, text, toolCall, type Reply } from "@/test/assistant/fakes";

let services: ReturnType<typeof fakeServices>;
let info: ReturnType<typeof vi.spyOn>;

const LEBRON = { type: "player", id: 2544, name: "LeBron James", subtitle: "LAL", url: "/players/2544", match: "exact" };
const STANDINGS = [
  { team_id: 1610612760, team_name: "Thunder", conference: "West", conference_rank: 1, wins: 25, losses: 5, win_pct: 0.833, streak: "W 3" },
  { team_id: 1610612752, team_name: "Knicks", conference: "East", conference_rank: 1, wins: 21, losses: 9, win_pct: 0.7 },
];

beforeEach(() => {
  vi.stubEnv("ANTHROPIC_API_KEY", "sk-test-key");
  vi.stubEnv("ASSISTANT_MODEL", "");
  vi.stubEnv("ASSISTANT_EFFORT", "");
  info = vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  services = fakeServices();
  services.backend("/v1/league_standings", () => envelope(STANDINGS));
  services.backend("/v1/search/suggestions", () => envelope([LEBRON]));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function run(script: Reply[], options: { conversation?: ChatMessage[]; limits?: Partial<typeof ANSWER_LIMITS>; signal?: AbortSignal } = {}) {
  services.model(...script);
  const events: AssistantEvent[] = [];
  await answer(options.conversation ?? [question("Who leads the West?")], (event) => events.push(event),
    options.signal ?? new AbortController().signal, { ...ANSWER_LIMITS, ...options.limits });
  return {
    events,
    text: events.flatMap((event) => (event.type === "text" ? [event.text] : [])).join(""),
    statuses: events.flatMap((event) => (event.type === "status" ? [event.text] : [])),
    cards: events.flatMap((event) => (event.type === "cards" ? event.cards : [])),
    last: events.at(-1),
    log: info.mock.calls.length ? JSON.parse(String(info.mock.calls.at(-1)![0]).replace("[assistant] ", "")) : null,
  };
}

const resultsOf = (request: number) =>
  services.asked[request].body.messages.at(-1).content.filter((block: { type: string }) => block.type === "tool_result");

describe("answering a question", () => {
  it("looks things up, streams the answer and shows cards for its links", async () => {
    const result = await run([
      { blocks: [{ type: "thinking", thinking: "", signature: "sig" }, toolCall("get_team_rankings", { conference: "West" })] },
      { blocks: [text("The [Oklahoma City Thunder](/teams/oklahoma-city-thunder) lead the West at 25-5.")], chunk: 7 },
    ]);
    expect(result.text).toBe("The [Oklahoma City Thunder](/teams/oklahoma-city-thunder) lead the West at 25-5.");
    expect(result.statuses).toContain("Checking the standings");
    expect(result.cards).toEqual([
      { type: "team", href: "/teams/oklahoma-city-thunder", teamId: 1610612760, name: "Oklahoma City Thunder", detail: "25-5" },
    ]);
    expect(result.events.slice(-2).map((event) => event.type)).toEqual(["cards", "done"]);

    const [assistant, results] = services.asked[1].body.messages.slice(-2);
    // Thinking goes back untouched, or the API rejects the next request.
    expect(assistant.content[0]).toMatchObject({ type: "thinking", signature: "sig" });
    const [block] = results.content;
    expect(block).toMatchObject({ type: "tool_result", tool_use_id: "toolu_get_team_rankings" });
    expect(block).not.toHaveProperty("is_error");
    expect(JSON.parse(block.content).teams).toEqual([
      { conference: "West", conference_rank: 1, team: "Oklahoma City Thunder", record: "25-5", win_pct: ".833", streak: "W3", path: "/teams/oklahoma-city-thunder" },
    ]);
  });

  it("answers a question about the game itself without a lookup or cards", async () => {
    const result = await run([{ blocks: [text("A pick and roll is a two-player play.")] }]);
    expect([result.text, result.cards, result.last]).toEqual(["A pick and roll is a two-player play.", [], { type: "done" }]);
    expect(services.backendCalls).toEqual([]);
  });

  it("runs lookups side by side and answers each one by its id", async () => {
    let running = 0;
    let most = 0;
    const slow = async (data: unknown) => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 20));
      running -= 1;
      return envelope(data);
    };
    services.backend("/v1/league_standings", () => slow(STANDINGS));
    services.backend("/v1/news", () => slow([]));
    await run([
      { blocks: [toolCall("get_team_rankings", {}, "a"), toolCall("get_news_and_videos", { kind: "stories" }, "b")] },
      { blocks: [text("Done.")] },
    ]);
    expect(most).toBe(2);
    expect(resultsOf(1).map((block: { tool_use_id: string }) => block.tool_use_id)).toEqual(["a", "b"]);
  });

  it.each([["down", () => failure(503)], ["unreachable", () => { throw new TypeError("fetch failed"); }], ["refusing", () => failure(422)]])(
    "tells the model when the backend is %s, instead of handing it nothing", async (_, handler) => {
      services.backend("/v1/league_standings", handler);
      const result = await run([{ blocks: [toolCall("get_team_rankings", {})] }, { blocks: [text("The standings could not be loaded.")] }]);
      const [block] = resultsOf(1);
      expect(block.is_error).toBe(true);
      expect(block.content).toMatch(/could not be loaded right now.*Do not say that there is none/);
      expect(result.last).toEqual({ type: "done" });
    });

  it("tells the model when nobody has the name", async () => {
    services.backend("/v1/search/suggestions", () => envelope([]));
    await run([{ blocks: [toolCall("get_player", { player: "Zxcv Qwerty" })] }, { blocks: [text("No such player.")] }]);
    expect(resultsOf(1)[0]).toMatchObject({ is_error: true, content: expect.stringContaining('No player named "Zxcv Qwerty"') });
  });

  it.each([
    ["an unknown tool", toolCall("drop_tables", {}), /no tool called drop_tables/],
    ["a bad value", toolCall("get_team_rankings", { season: "2025" }), /not valid[^]*Write a season like/],
    ["a made-up field", toolCall("get_team_rankings", { division: "Pacific" }), /not valid[^]*division/],
    ["a name every object has", toolCall("constructor", {}), /no tool called constructor/],
  ])("refuses %s before anything runs", async (_, call, message) => {
    await run([{ blocks: [call] }, { blocks: [text("Sorry.")] }]);
    expect(resultsOf(1)[0]).toMatchObject({ is_error: true, content: expect.stringMatching(message) });
    expect(services.backendCalls).toEqual([]);
  });

  it("turns links no tool returned into plain text, even when a chunk ends inside one", async () => {
    for (const chunk of [1, 3, 11]) {
      const result = await run([{ blocks: [text("[Jordan](/players/893) and [this](https://evil.example/x) and https://evil.example/y.")], chunk }]);
      expect(result.text).toBe("Jordan and this and evil.example.");
      expect(result.cards).toEqual([]);
    }
  });

  it("leaves out what the model says before a lookup, but keeps a real start of an answer", async () => {
    const short = await run([{ blocks: [text("Let me check that."), toolCall("get_team_rankings", {})] }, { blocks: [text("Thunder.")] }]);
    expect(short.text).toBe("Thunder.");
    const opening = "A play-in is a short tournament. ".repeat(8).trim();
    const long = await run([{ blocks: [text(opening), toolCall("get_team_rankings", {})] }, { blocks: [text("Thunder.")] }]);
    expect(long.text).toBe(`${opening}\n\nThunder.`);
  });

  it("sends the earlier conversation, and today's date only beside the question", async () => {
    await run([{ blocks: [text("Yes.")] }], { conversation: [question("Hi"), { role: "assistant", content: "Hello" }, question("Is LeBron playing?")] });
    const { messages, system } = services.asked[0].body;
    expect(messages.slice(0, 2)).toEqual([{ role: "user", content: "Hi" }, { role: "assistant", content: "Hello" }]);
    expect(messages[2].content).toEqual([{ type: "text", text: expect.stringMatching(/^Today is .+ The current NBA season is \d{4}-\d{2}/) }, { type: "text", text: "Is LeBron playing?" }]);
    expect(system).toEqual([{ type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }]);
    expect(SYSTEM_PROMPT).not.toMatch(/20\d\d-\d\d(?!\d)/);
  });
});

describe("the request for each model", () => {
  const SHARED = ["model", "max_tokens", "system", "tools", "messages", "stream", "output_config", "cache_control"];

  it("asks Claude Opus 5.6 with fallbacks on", async () => {
    await run([{ blocks: [text("Hi.")] }]);
    const { body, headers } = services.asked[0];
    expect(body).toMatchObject({ model: "claude-opus-5-6", output_config: { effort: "low" }, fallbacks: "default", stream: true });
    expect(Object.keys(body).sort()).toEqual([...SHARED, "fallbacks"].sort());
    expect(headers.get("anthropic-beta")).toContain("server-side-fallback-2026-07-01");
  });

  it("asks Claude Haiku 5.5 without them, because it rejects them", async () => {
    vi.stubEnv("ASSISTANT_MODEL", "claude-haiku-5-5");
    vi.stubEnv("ASSISTANT_EFFORT", "medium");
    await run([{ blocks: [text("Hi.")] }]);
    const { body, headers } = services.asked[0];
    expect(body).toMatchObject({ model: "claude-haiku-5-5", output_config: { effort: "medium" } });
    expect(Object.keys(body).sort()).toEqual([...SHARED].sort());
    expect(headers.get("anthropic-beta") ?? "").not.toContain("fallback");
  });

  it("falls back to low effort when the setting is not a real level", async () => {
    vi.stubEnv("ASSISTANT_EFFORT", "extreme");
    await run([{ blocks: [text("Hi.")] }]);
    expect(services.asked[0].body.output_config).toEqual({ effort: "low" });
  });

  it("opens every request with the same bytes, so the cached part is reused", async () => {
    await run([{ blocks: [toolCall("get_team_rankings", {})] }, { blocks: [text("A.")] }]);
    await run([{ blocks: [text("B.")] }], { conversation: [question("Something else")] });
    expect(services.asked).toHaveLength(3);
    const prefixes = services.asked.map(({ body }) => JSON.stringify([body.tools, body.system]));
    expect(new Set(prefixes).size).toBe(1);
  });

  it("describes every tool with a closed schema", async () => {
    await run([{ blocks: [text("Hi.")] }]);
    for (const tool of services.asked[0].body.tools) {
      expect(tool.input_schema).toMatchObject({ type: "object", additionalProperties: false });
      expect(tool.description.length).toBeGreaterThan(60);
    }
  });
});

describe("when a safety filter hands over to another model", () => {
  const handover: Reply["blocks"] = [
    { type: "thinking", thinking: "", signature: "first" },
    toolCall("get_news_and_videos", { kind: "stories" }, "dropped"),
    { type: "fallback", from: { model: "claude-opus-5-6" }, to: { model: "claude-opus-5" } },
    { type: "thinking", thinking: "", signature: "second" },
    toolCall("get_team_rankings", {}, "kept"),
  ];

  it("runs only the second model's lookups and sends back only what it may", async () => {
    const result = await run([{ blocks: handover, model: "claude-opus-5" }, { blocks: [text("Thunder.")], model: "claude-opus-5" }]);
    const content = services.asked[1].body.messages.at(-2).content;
    expect(content.map((block: { type: string; signature?: string; id?: string }) => block.signature ?? block.id ?? block.type)).toEqual(["fallback", "second", "kept"]);
    expect(resultsOf(1).map((block: { tool_use_id: string }) => block.tool_use_id)).toEqual(["kept"]);
    expect(services.backendCalls.join()).not.toContain("/v1/news");
    expect(result.log).toMatchObject({ model: "claude-opus-5-6", served_by: "claude-opus-5" });
  });
});

describe("limits", () => {
  const lookup = (): Reply => ({ blocks: [toolCall("get_team_rankings", {})] });

  it("stops offering lookups after the last round and still answers", async () => {
    const result = await run([lookup(), lookup(), { blocks: [text("Here is what I found.")] }], { limits: { toolRounds: 2 } });
    expect(result.last).toEqual({ type: "done" });
    expect(services.asked).toHaveLength(3);
    expect(services.asked.map(({ body }) => body.tool_choice?.type)).toEqual([undefined, undefined, "none"]);
    // The tools stay listed: removing them would change the cached part.
    expect(services.asked[2].body.tools).toEqual(services.asked[0].body.tools);
    expect(services.asked[2].body).not.toHaveProperty("cache_control");
    expect(services.asked[2].body.messages.at(-1).content.at(-1).text).toMatch(/no lookups left/);
  });

  it("wraps up when time is running out", async () => {
    await run([lookup(), { blocks: [text("Quick answer.")] }], { limits: { wrapUpMs: -1 } });
    expect(services.asked[1].body.tool_choice).toEqual({ type: "none" });
  });

  it("runs at most a few lookups at once", async () => {
    await run([
      { blocks: [toolCall("get_team_rankings", {}, "a"), toolCall("get_team_rankings", {}, "b"), toolCall("get_team_rankings", {}, "c")] },
      { blocks: [text("Done.")] },
    ], { limits: { toolsPerRound: 2 } });
    expect(resultsOf(1).map((block: { is_error?: boolean }) => Boolean(block.is_error))).toEqual([false, false, true]);
  });

  it("caps what one question may look up, and answers with what fitted", async () => {
    const one = (await run([lookup(), { blocks: [text("Done.")] }])).log.lookup_chars;
    expect(one).toBeGreaterThan(0);
    services.asked.length = 0;
    const result = await run([
      { blocks: [toolCall("get_team_rankings", {}, "a"), toolCall("get_team_rankings", {}, "b")] },
      { blocks: [text("Here is what I found.")] },
    ], { limits: { lookupChars: one } });
    const results = resultsOf(1);
    expect(results.map((block: { is_error?: boolean }) => Boolean(block.is_error))).toEqual([false, true]);
    expect(results[1].content).toMatch(/no room left/);
    expect(services.asked[1].body.tool_choice).toEqual({ type: "none" });
    expect(result.last).toEqual({ type: "done" });
    expect(result.log.lookup_chars).toBe(one);
  });

  it("stops looking things up once a question has cost enough", async () => {
    await run([lookup(), { blocks: [text("Quick answer.")] }], { limits: { lookupOutputTokens: 1 } });
    expect(services.asked[1].body.tool_choice).toEqual({ type: "none" });
  });

  it("caps the output of every request and the number of cards", async () => {
    const result = await run([
      { blocks: [toolCall("get_team_rankings", {})] },
      { blocks: [text("[a](/teams/oklahoma-city-thunder) [b](/teams/new-york-knicks)")] },
    ], { limits: { cards: 1 } });
    expect(result.cards).toHaveLength(1);
    expect(services.asked[0].body.max_tokens).toBe(ANSWER_LIMITS.outputTokens);
  });

  it.each([["a model", [{ hangs: true }] as Reply[]], ["a lookup", [lookup()]]])("gives up on %s that never finishes", async (_, script) => {
    services.backend("/v1/league_standings", () => new Promise<Response>(() => {}));
    const result = await run(script, { limits: { totalMs: 60 } });
    expect(result.last).toMatchObject({ type: "error", code: "unavailable", message: expect.stringContaining("too long") });
    expect(result.log.outcome).toBe("unavailable");
  });
});

describe("when the model does not finish", () => {
  it.each([
    ["a refusal", { stop: "refusal", blocks: [] }, "refused", /can't help/],
    ["an answer that is too long", { stop: "max_tokens", blocks: [text("The Lakers")] }, "unavailable", /too long to finish/],
    ["a full context", { stop: "model_context_window_exceeded", blocks: [] }, "unavailable", /too long to finish/],
    ["an empty answer", { blocks: [] }, "unavailable", /not available/],
    ["a stop reason nobody expects", { stop: "pause_turn", blocks: [] }, "unavailable", /not available/],
    ["a bad key", { status: 401, errorType: "authentication_error" }, "unavailable", /not available/],
    ["an unpaid bill", { status: 402, errorType: "billing_error" }, "unavailable", /not available/],
    ["a forbidden model", { status: 403, errorType: "permission_error" }, "unavailable", /not available/],
    ["an unknown model", { status: 404, errorType: "not_found_error" }, "unavailable", /not available/],
    ["a request it rejects", { status: 400, errorType: "invalid_request_error" }, "unavailable", /not available/],
    ["a server error", { status: 500, errorType: "api_error" }, "unavailable", /not available/],
    ["its own timeout", { status: 504, errorType: "timeout_error" }, "unavailable", /took too long/],
    ["the spending limit", { status: 429, errorType: "rate_limit_error", errorDetails: { error_code: "enforced_spend_limit_reached" } }, "unavailable", /not available/],
    ["an overload", { status: 529, errorType: "overloaded_error" }, "busy", /busy/],
    ["an overload in the middle of a stream", { breaks: "overloaded_error", blocks: [text("The")] }, "busy", /busy/],
    ["a failure in the middle of a stream", { breaks: "api_error", blocks: [text("The")] }, "unavailable", /not available/],
  ] as [string, Reply, string, RegExp][])("explains %s", async (_, reply, code, message) => {
    const result = await run([reply]);
    expect(result.last).toEqual({ type: "error", code, message: expect.stringMatching(message) });
    expect(result.events.some((event) => event.type === "done")).toBe(false);
    expect(JSON.stringify(result.events)).not.toContain("secret detail");
    expect(result.log.outcome).toBe(code);
  });

  it("passes on how long to wait after a rate limit", async () => {
    const result = await run([{ status: 429, errorType: "rate_limit_error", headers: { "retry-after": "40" } }]);
    expect(result.last).toMatchObject({ code: "busy", retryAfter: 40 });
  });

  it("never runs a lookup from a reply that was cut off", async () => {
    await run([{ stop: "max_tokens", blocks: [toolCall("get_team_rankings", {})] }]);
    await run([{ stop: "refusal", blocks: [toolCall("get_team_rankings", {})] }]);
    expect(services.backendCalls).toEqual([]);
  });

  it("keeps back text a refusal cut off", async () => {
    expect((await run([{ stop: "refusal", blocks: [text("Sure, first")] }])).text).toBe("");
  });

  it("explains a lost connection", async () => {
    vi.stubGlobal("fetch", async () => { throw new TypeError("fetch failed"); });
    expect((await run([])).last).toMatchObject({ type: "error", code: "unavailable" });
  });
});

describe("when the visitor leaves", () => {
  it("stops the model and says nothing more", async () => {
    const visitor = new AbortController();
    setTimeout(() => visitor.abort(), 30);
    const result = await run([{ hangs: true, blocks: [text("x".repeat(200))] }], { signal: visitor.signal });
    expect(services.signals[0].aborted).toBe(true);
    expect(result.events.some((event) => event.type === "done" || event.type === "error")).toBe(false);
    expect(result.log.outcome).toBe("left");
  });

  it("does not ask the model again once they are gone", async () => {
    const visitor = new AbortController();
    services.backend("/v1/league_standings", () => { visitor.abort(); return envelope(STANDINGS); });
    await run([{ blocks: [toolCall("get_team_rankings", {})] }], { signal: visitor.signal });
    expect(services.asked).toHaveLength(1);
  });
});

describe("the log", () => {
  it("holds usage and timing, and nothing about the visitor", async () => {
    const result = await run([{ blocks: [toolCall("get_player", { player: "LeBron James" })] }, { blocks: [text("Private answer.")] }], {
      conversation: [question("My private question")],
    });
    expect(result.log).toEqual({
      model: "claude-opus-5-6", served_by: "claude-opus-5-6", rounds: 2, tools: 1,
      lookup_chars: expect.any(Number), input: 200, cache_read: 8000, cache_write: 0, output: 100, ms: expect.any(Number), outcome: "answered",
    });
    const logged = JSON.stringify([info.mock.calls, vi.mocked(console.warn).mock.calls, vi.mocked(console.error).mock.calls]);
    expect(logged).not.toMatch(/private|sk-test-key|backend-secret/i);
  });
});
