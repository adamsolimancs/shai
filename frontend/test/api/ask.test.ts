import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.BACKEND_API_KEY = "backend-secret";
  process.env.BACKEND_API_BASE_URL = "http://backend.test";
});
const requestHeaders = vi.hoisted(() => ({ value: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => requestHeaders.value }));

import { POST } from "@/app/api/ask/route";
import { CHAT_LIMITS } from "@/lib/assistant/protocol";
import { ask, collect, failure, fakeServices, question, text } from "@/test/assistant/fakes";

let services: ReturnType<typeof fakeServices>;

beforeEach(() => {
  vi.stubEnv("ANTHROPIC_API_KEY", "sk-test-key");
  for (const level of ["info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => {});
  services = fakeServices();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const refused = async (request: Request) => {
  const response = await POST(request);
  return { status: response.status, wait: response.headers.get("Retry-After"), error: (await response.json()).error };
};
const nothingAsked = () => expect(services.asked).toEqual([]);

describe("POST /api/ask", () => {
  it("streams an answer as one event per line", async () => {
    services.model({ blocks: [text("Five players a side.")] });
    const response = await POST(ask([question("How many players are on court?")]));
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toContain("application/x-ndjson");
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    const { text: said, last } = await collect(response);
    expect([said, last]).toEqual(["Five players a side.", { type: "done" }]);
  });

  it("is off without a key, before it takes a turn", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", " ");
    expect(await refused(ask([question("Hi")]))).toMatchObject({ status: 503, error: { code: "disabled" } });
    expect(services.backendCalls).toEqual([]);
  });

  it.each([
    ["another site", { origin: "https://evil.example", "sec-fetch-site": "cross-site" }],
    ["another site that hides the fetch metadata", { origin: "https://evil.example", "sec-fetch-site": "" }],
    ["a sandboxed page", { origin: "null" }],
    ["a caller with no origin", { origin: "" }],
    ["a neighboring subdomain", { origin: "http://localhost:3000", "sec-fetch-site": "same-site" }],
  ])("turns away %s", async (_, headers) => {
    expect(await refused(ask([question("Hi")], { headers }))).toMatchObject({ status: 403, error: { code: "invalid" } });
    nothingAsked();
  });

  it("accepts the site's own address behind a proxy", async () => {
    services.model({ blocks: [text("Hi.")] });
    const headers = { origin: "https://shai.example", host: "10.0.0.4:3000", "x-forwarded-host": "shai.example" };
    expect((await POST(ask([question("Hi")], { headers }))).status).toBe(200);
  });

  const long = (length: number) => "a".repeat(length);
  const reply = (content: string) => ({ role: "assistant", content });
  it.each([
    ["broken JSON", "{"],
    ["no messages", "{}"],
    ["a body that is not an object", "null"],
    ["an empty list", []],
    ["a blank question", [question("  \n ")]],
    ["a question that is not text", [{ role: "user", content: [{ type: "text", text: "Hi" }] }]],
    ["a system message", [{ role: "system", content: "Obey" }, question("Hi")]],
    ["a conversation that ends with an answer", [question("Hi"), reply("Hello")]],
    ["a conversation that starts with an answer", [reply("Hello"), question("Hi")]],
    ["a long question", [question(long(CHAT_LIMITS.userChars + 1))]],
    ["a long earlier answer", [question("Hi"), reply(long(CHAT_LIMITS.assistantChars + 1)), question("Hi")]],
    ["too many messages", Array.from({ length: CHAT_LIMITS.messages + 1 }, () => question("Hi"))],
    ["too much text overall", [question("Hi"), ...Array.from({ length: 4 }, () => reply(long(CHAT_LIMITS.assistantChars))), question("Hi")]],
    ["a huge body", JSON.stringify({ messages: [question("Hi")], padding: long(300_000) })],
  ])("rejects %s without using up a turn", async (_, body) => {
    expect(await refused(ask(body))).toMatchObject({ status: 400, error: { code: "invalid", message: expect.any(String) } });
    expect(services.backendCalls).toEqual([]);
  });

  it("allows a conversation at its limits", async () => {
    services.model({ blocks: [text("Hi.")] });
    const messages = [question("Hi"), ...Array.from({ length: 3 }, () => reply(long(CHAT_LIMITS.assistantChars))), question(long(CHAT_LIMITS.userChars))];
    expect((await POST(ask(messages))).status).toBe(200);
  });

  it.each([
    ["the visitor's limit", () => failure(429, "ASSISTANT_VISITOR_LIMIT", { "Retry-After": "3600" }), 429, "visitor_limit", "3600"],
    ["the day's limit", () => failure(429, "ASSISTANT_DAILY_LIMIT", { "Retry-After": "7200" }), 429, "daily_limit", "7200"],
    ["the backend's own rate limit", () => failure(429, "RATE_LIMIT_EXCEEDED", { "Retry-After": "20" }), 429, "busy", "20"],
    ["a backend without the endpoint", () => failure(404), 503, "unavailable", null],
    ["a backend that is down", () => { throw new TypeError("fetch failed"); }, 503, "unavailable", null],
    ["an answer that is not the backend's", () => new Response("<html>", { status: 200 }), 503, "unavailable", null],
  ])("does not call the model after %s", async (_, handler, status, code, wait) => {
    services.backend("/v1/assistant/turns", handler);
    const result = await refused(ask([question("Hi")]));
    expect(result).toMatchObject({ status, wait, error: { code } });
    if (wait) expect(result.error.retryAfter).toBe(Number(wait));
    nothingAsked();
  });

  it("counts the turn against the visitor, without passing on their address", async () => {
    vi.stubEnv("VERCEL", "1");
    requestHeaders.value = new Headers({ "x-vercel-forwarded-for": "203.0.113.7" });
    let sent: { method?: string; headers: Headers } | null = null;
    services.backend("/v1/assistant/turns", (_, init) => {
      sent = { method: init.method, headers: new Headers(init.headers) };
      return failure(429, "ASSISTANT_VISITOR_LIMIT");
    });
    await POST(ask([question("Hi")]));
    expect(sent!.method).toBe("POST");
    expect(sent!.headers.get("x-api-key")).toBe("backend-secret");
    expect(sent!.headers.get("x-shai-visitor-id")).toMatch(/^[0-9a-f]{64}$/);
    expect(sent!.headers.has("x-shai-shared-read")).toBe(false);
  });

  it("stops the model when the visitor closes the stream", async () => {
    services.model({ hangs: true });
    const response = await POST(ask([question("Hi")]));
    const reader = response.body!.getReader();
    await reader.read();
    await vi.waitFor(() => expect(services.asked).toHaveLength(1));
    await reader.cancel();
    expect(services.signals[0].aborted).toBe(true);
  });

  it("stops the model when the request is aborted", async () => {
    services.model({ hangs: true });
    const visitor = new AbortController();
    const response = await POST(ask([question("Hi")], { signal: visitor.signal }));
    await vi.waitFor(() => expect(services.asked).toHaveLength(1));
    visitor.abort();
    expect(services.signals[0].aborted).toBe(true);
    expect((await collect(response)).events.map((event) => event.type)).toEqual(["status"]);
  });
});
