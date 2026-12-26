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
  vi.stubEnv("OPENAI_API_KEY", "sk-test-key");
  for (const name of ["ASSISTANT_MODEL", "ASSISTANT_EFFORT", "ASSISTANT_HARD_MODEL", "ASSISTANT_HARD_EFFORT", "OPENAI_BASE_URL"]) vi.stubEnv(name, name === "OPENAI_BASE_URL" ? undefined : "");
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

async function run(script: Reply[], options: { conversation?: ChatMessage[]; limits?: Partial<typeof ANSWER_LIMITS>; signal?: AbortSignal; id?: string } = {}) {
  services.model(...script);
  const events: AssistantEvent[] = [];
  await answer(options.conversation ?? [question("Who leads the West?")], (event) => events.push(event),
    { signal: options.signal ?? new AbortController().signal, id: options.id ?? null }, { ...ANSWER_LIMITS, ...options.limits });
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
  services.asked[request].body.input.filter((item: { type?: string }) => item.type === "function_call_output");

describe("answering a question", () => {
  it("looks things up, streams the answer and shows cards for its links", async () => {
    const result = await run([
      { blocks: [{ type: "reasoning", id: "rs_1" }, toolCall("get_team_rankings", { conference: "West" })] },
      { blocks: [text("The [Oklahoma City Thunder](/teams/oklahoma-city-thunder) lead the West at 25-5.")], chunk: 7 },
    ]);
    expect(result.text).toBe("The [Oklahoma City Thunder](/teams/oklahoma-city-thunder) lead the West at 25-5.");
    expect(result.statuses).toContain("Checking the standings");
    expect(result.cards).toEqual([
      { type: "team", href: "/teams/oklahoma-city-thunder", teamId: 1610612760, name: "Oklahoma City Thunder", detail: "25-5" },
    ]);
    expect(result.events.slice(-2).map((event) => event.type)).toEqual(["cards", "done"]);

    const [first, second] = services.asked.map(({ body }) => body.input);
    // The conversation is only added to. Any change to its start would drop the model's
    // thinking and cost the full price again.
    expect(second.slice(0, first.length)).toEqual(first);
    expect(second.slice(first.length)).toMatchObject([
      { type: "reasoning", encrypted_content: "sealed-rs_1" },
      { type: "function_call", call_id: "call_get_team_rankings", name: "get_team_rankings", arguments: '{"conference":"West"}' },
      { type: "function_call_output", call_id: "call_get_team_rankings" },
    ]);
    const [block] = resultsOf(1);
    expect(JSON.parse(block.output).teams).toEqual([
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
    expect(resultsOf(1).map((block: { call_id: string }) => block.call_id)).toEqual(["a", "b"]);
  });

  it.each([["down", () => failure(503)], ["unreachable", () => { throw new TypeError("fetch failed"); }], ["refusing", () => failure(422)]])(
    "tells the model when the backend is %s, instead of handing it nothing", async (_, handler) => {
      services.backend("/v1/league_standings", handler);
      const result = await run([{ blocks: [toolCall("get_team_rankings", {})] }, { blocks: [text("The standings could not be loaded.")] }]);
      const [block] = resultsOf(1);
      expect(block.output).toMatch(/^Error: .*could not be loaded right now.*Do not say that there is none/);
      expect(result.last).toEqual({ type: "done" });
    });

  it("tells the model when nobody has the name", async () => {
    services.backend("/v1/search/suggestions", () => envelope([]));
    await run([{ blocks: [toolCall("get_player", { player: "Zxcv Qwerty" })] }, { blocks: [text("No such player.")] }]);
    expect(resultsOf(1)[0]).toMatchObject({ output: expect.stringContaining('Error: No player named "Zxcv Qwerty"') });
  });

  it.each([
    ["an unknown tool", toolCall("drop_tables", {}), /no tool called drop_tables/],
    ["a bad value", toolCall("get_team_rankings", { season: "2025" }), /not valid[^]*Write a season like/],
    ["a made-up field", toolCall("get_team_rankings", { division: "Pacific" }), /not valid[^]*division/],
    ["words that are not JSON", toolCall("get_team_rankings", "{oops"), /not valid/],
    ["a name every object has", toolCall("constructor", {}), /no tool called constructor/],
  ])("refuses %s before anything runs", async (_, call, message) => {
    await run([{ blocks: [call] }, { blocks: [text("Sorry.")] }]);
    expect(resultsOf(1)[0]).toMatchObject({ output: expect.stringMatching(message) });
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

  it("goes by what the model calls its text, when it says", async () => {
    const remark = "Let me look at the whole table first, and then at each team in it. ".repeat(5);
    const looked = await run([{ blocks: [text(remark, "commentary"), toolCall("get_team_rankings", {})] }, { blocks: [text("Thunder.", "final_answer")] }]);
    expect(looked.text).toBe("Thunder.");
    // Nothing else came, so this was the answer after all.
    expect((await run([{ blocks: [text("Thunder.", "commentary")] }])).text).toBe("Thunder.");
  });

  it("sends the earlier conversation, and today's date only beside the question", async () => {
    await run([{ blocks: [text("Yes.")] }], { conversation: [question("Hi"), { role: "assistant", content: "Hello" }, question("Is LeBron playing?")] });
    const [system, ...messages] = services.asked[0].body.input;
    expect(messages.slice(0, 2)).toEqual([{ role: "user", content: "Hi" }, { role: "assistant", content: "Hello" }]);
    expect(messages[2].content).toEqual([
      { type: "input_text", text: expect.stringMatching(/^Today is .+ The current NBA season is \d{4}-\d{2}/) }, { type: "input_text", text: "Is LeBron playing?" },
    ]);
    // The mark is what lets one visitor's question reuse the start of another's.
    expect(system).toEqual({ role: "developer", content: [{ type: "input_text", text: SYSTEM_PROMPT, prompt_cache_breakpoint: { mode: "explicit" } }] });
    expect(SYSTEM_PROMPT).not.toMatch(/20\d\d-\d\d(?!\d)/);
  });
});

describe("the request", () => {
  it("asks the fast model, and leaves no copy with OpenAI", async () => {
    await run([{ blocks: [text("Hi.")] }]);
    const { body, headers } = services.asked[0];
    expect(body).toMatchObject({ model: "gpt-6.1-terra", reasoning: { effort: "low" }, tool_choice: "auto", store: false, stream: true });
    // Neither model takes a temperature, and only what is listed here has been checked against the API's guides.
    expect(Object.keys(body).sort()).toEqual(["input", "max_output_tokens", "model", "reasoning", "store", "stream", "tool_choice", "tools"]);
    expect(headers.get("authorization")).toBe("Bearer sk-test-key");
  });

  it("uses the models and efforts from the settings, and low when an effort is not a real level", async () => {
    vi.stubEnv("ASSISTANT_MODEL", "gpt-6-luna");
    vi.stubEnv("ASSISTANT_EFFORT", "extreme");
    vi.stubEnv("ASSISTANT_HARD_MODEL", "gpt-6.1-terra");
    vi.stubEnv("ASSISTANT_HARD_EFFORT", "high");
    await run([{ blocks: [toolCall("hand_over", {})] }, { blocks: [text("Hi.")] }]);
    expect(services.asked.map(({ body }) => [body.model, body.reasoning.effort])).toEqual([["gpt-6-luna", "low"], ["gpt-6.1-terra", "high"]]);
  });

  it("tells visitors apart without passing on the id the site uses", async () => {
    const id = "a".repeat(64);
    await run([{ blocks: [toolCall("get_team_rankings", {})] }, { blocks: [text("Hi.")] }], { id });
    await run([{ blocks: [text("Hi.")] }], { id: "b".repeat(64) });
    const [first, second, other] = services.asked.map(({ body }) => body.safety_identifier);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(second).toBe(first);
    expect(other).not.toBe(first);
    expect(JSON.stringify(services.asked)).not.toContain(id);
  });

  it("opens every request with the same bytes, so the cached part is reused", async () => {
    await run([{ blocks: [toolCall("get_team_rankings", {})] }, { blocks: [text("A.")] }]);
    await run([{ blocks: [text("B.")] }], { conversation: [question("Something else")] });
    expect(services.asked).toHaveLength(3);
    const prefixes = services.asked.map(({ body }) => JSON.stringify([body.tools, body.input[0]]));
    expect(new Set(prefixes).size).toBe(1);
  });

  it("describes every tool with a closed schema", async () => {
    await run([{ blocks: [text("Hi.")] }]);
    for (const tool of services.asked[0].body.tools) {
      expect(tool).toMatchObject({ type: "function", strict: false, parameters: { type: "object", additionalProperties: false } });
      expect(tool.description.length).toBeGreaterThan(60);
    }
  });
});

describe("a hard question", () => {
  const models = () => services.asked.map(({ body }) => body.model);
  const offered = (request: number) => services.asked[request].body.tools.map((tool: { name: string }) => tool.name);

  it("goes to the strong model when the fast one says so, with a fresh start", async () => {
    const result = await run([
      { blocks: [{ type: "reasoning", id: "rs_1" }, toolCall("hand_over", {}), toolCall("get_team_rankings", {})] },
      { blocks: [toolCall("get_team_rankings", {})] },
      { blocks: [text("The Thunder.")] },
    ]);
    expect(models()).toEqual(["gpt-6.1-terra", "gpt-6.2-sol", "gpt-6.2-sol"]);
    expect(services.asked[1].body).toMatchObject({ reasoning: { effort: "medium" } });
    expect(services.asked[1].body.input).toEqual(services.asked[0].body.input);
    expect(offered(0)).toContain("hand_over");
    expect(offered(1)).not.toContain("hand_over");
    expect(result.statuses).toContain("Taking a closer look");
    expect([result.text, result.last]).toEqual(["The Thunder.", { type: "done" }]);
    expect(result.log).toMatchObject({ model: "gpt-6.2-sol", rounds: 3, tools: 1, usage: { "gpt-6.1-terra": { output: 50 }, "gpt-6.2-sol": { output: 100 } } });
  });

  it("goes there by itself when the fast model keeps looking things up, with what was found", async () => {
    const lookup = (id: string): Reply => ({ blocks: [toolCall("get_team_rankings", {}, id)] });
    await run([lookup("a"), lookup("b"), { blocks: [text("The Thunder.")] }]);
    expect(models()).toEqual(["gpt-6.1-terra", "gpt-6.1-terra", "gpt-6.2-sol"]);
    expect(resultsOf(2).map((block: { call_id: string }) => block.call_id)).toEqual(["a", "b"]);
  });

  it("stays put when both models are the same", async () => {
    vi.stubEnv("ASSISTANT_HARD_MODEL", "gpt-6.1-terra");
    await run([{ blocks: [text("Hi.")] }]);
    expect(offered(0)).not.toContain("hand_over");
  });

  it("leaves easy questions with the fast model", async () => {
    await run([{ blocks: [toolCall("get_team_rankings", {})] }, { blocks: [text("The Thunder.")] }]);
    expect(models()).toEqual(["gpt-6.1-terra", "gpt-6.1-terra"]);
  });
});

describe("limits", () => {
  const lookup = (): Reply => ({ blocks: [toolCall("get_team_rankings", {})] });

  it("stops offering lookups after the last round and still answers", async () => {
    const result = await run([lookup(), lookup(), { blocks: [text("Here is what I found.")] }], { limits: { toolRounds: 2 } });
    expect(result.last).toEqual({ type: "done" });
    expect(services.asked).toHaveLength(3);
    expect(services.asked.map(({ body }) => body.tool_choice)).toEqual(["auto", "auto", "none"]);
    // The tools stay listed: removing them would change the cached part.
    expect(services.asked[2].body.tools).toEqual(services.asked[0].body.tools);
    expect(services.asked[2].body.input.at(-1)).toEqual({ role: "developer", content: expect.stringMatching(/no lookups left/) });
  });

  it("wraps up when time is running out", async () => {
    await run([lookup(), { blocks: [text("Quick answer.")] }], { limits: { wrapUpMs: -1 } });
    expect(services.asked[1].body.tool_choice).toBe("none");
  });

  it("runs at most a few lookups at once", async () => {
    await run([
      { blocks: [toolCall("get_team_rankings", {}, "a"), toolCall("get_team_rankings", {}, "b"), toolCall("get_team_rankings", {}, "c")] },
      { blocks: [text("Done.")] },
    ], { limits: { toolsPerRound: 2 } });
    expect(resultsOf(1).map((block: { output: string }) => block.output.startsWith("Error: "))).toEqual([false, false, true]);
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
    expect(results.map((block: { output: string }) => block.output.startsWith("Error: "))).toEqual([false, true]);
    expect(results[1].output).toMatch(/no room left/);
    expect(services.asked[1].body.tool_choice).toBe("none");
    expect(result.last).toEqual({ type: "done" });
    expect(result.log.lookup_chars).toBe(one);
  });

  it("stops looking things up once a question has cost enough", async () => {
    await run([lookup(), { blocks: [text("Quick answer.")] }], { limits: { lookupOutputTokens: 1 } });
    expect(services.asked[1].body.tool_choice).toBe("none");
  });

  it("caps the output of every request and the number of cards", async () => {
    const result = await run([
      { blocks: [toolCall("get_team_rankings", {})] },
      { blocks: [text("[a](/teams/oklahoma-city-thunder) [b](/teams/new-york-knicks)")] },
    ], { limits: { cards: 1 } });
    expect(result.cards).toHaveLength(1);
    expect(services.asked[0].body.max_output_tokens).toBe(4_000);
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
    ["a refusal", { blocks: [{ type: "refusal", refusal: "I can't help with that." }] }, "refused", /can't help/],
    ["a filtered answer", { incomplete: "content_filter", blocks: [text("The")] }, "refused", /can't help/],
    ["a question against the rules", { status: 400, code: "invalid_prompt", errorType: "invalid_request_error" }, "refused", /can't help/],
    ["a question against the rules, noticed late", { failed: "bio_policy" }, "refused", /can't help/],
    ["an answer that is too long", { incomplete: "max_output_tokens", blocks: [text("The Lakers")] }, "unavailable", /too long to finish/],
    ["an empty answer", { blocks: [] }, "unavailable", /not available/],
    ["an early stop nobody expects", { incomplete: "steered", blocks: [text("The")] }, "unavailable", /not available/],
    ["a stream without a result", { ends: true, blocks: [text("The")] }, "unavailable", /not available/],
    ["a bad key", { status: 401, code: "invalid_api_key" }, "unavailable", /not available/],
    ["a forbidden model", { status: 403 }, "unavailable", /not available/],
    ["an unknown model", { status: 404, code: "model_not_found" }, "unavailable", /not available/],
    ["a request it rejects", { status: 400, code: "unsupported_parameter" }, "unavailable", /not available/],
    ["a server error", { status: 500 }, "unavailable", /not available/],
    ["an empty balance", { status: 429, code: "credit_balance_exhausted", errorType: "insufficient_quota" }, "unavailable", /not available/],
    ["the spending limit", { status: 429, code: "project_spend_limit_exceeded" }, "unavailable", /not available/],
    ["an overload", { status: 503, code: "server_is_overloaded" }, "busy", /busy/],
    ["an overload in the middle of a stream", { breaks: "rate_limit_exceeded", blocks: [text("The")] }, "busy", /busy/],
    ["a failure in the middle of a stream", { breaks: "server_error", blocks: [text("The")] }, "unavailable", /not available/],
    ["a failure it reports as its result", { failed: "server_error", blocks: [text("The")] }, "unavailable", /not available/],
  ] as [string, Reply, string, RegExp][])("explains %s", async (_, reply, code, message) => {
    const result = await run([reply]);
    expect(result.last).toEqual({ type: "error", code, message: expect.stringMatching(message) });
    expect(result.events.some((event) => event.type === "done")).toBe(false);
    expect(JSON.stringify(result.events)).not.toContain("secret detail");
    expect(result.log.outcome).toBe(code);
  });

  it("passes on how long to wait after a rate limit", async () => {
    const result = await run([{ status: 429, code: "rate_limit_exceeded", headers: { "retry-after": "40" } }]);
    expect(result.last).toMatchObject({ code: "busy", retryAfter: 40 });
  });

  it("never runs a lookup from a reply that was cut off", async () => {
    await run([{ incomplete: "max_output_tokens", blocks: [toolCall("get_team_rankings", {})] }]);
    await run([{ incomplete: "content_filter", blocks: [toolCall("get_team_rankings", {})] }]);
    expect(services.backendCalls).toEqual([]);
  });

  it("keeps back text a refusal cut off", async () => {
    expect((await run([{ incomplete: "content_filter", blocks: [text("Sure, first")] }])).text).toBe("");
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
      model: "gpt-6.1-terra", rounds: 2, tools: 1, lookup_chars: expect.any(Number),
      usage: { "gpt-6.1-terra": { input: 200, cache_read: 7600, cache_write: 400, output: 100 } }, ms: expect.any(Number), outcome: "answered",
    });
    const logged = JSON.stringify([info.mock.calls, vi.mocked(console.warn).mock.calls, vi.mocked(console.error).mock.calls]);
    expect(logged).not.toMatch(/private|sk-test-key|backend-secret/i);
  });
});
