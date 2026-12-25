import { vi } from "vitest";

import { readEvents, type AssistantEvent, type ChatMessage } from "@/lib/assistant/protocol";

// Stands in for both services the assistant calls: the Claude API, which streams scripted
// replies, and the ShAI backend, which answers from a table of paths.

type Block =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string; signature: string }
  | { type: "fallback"; from: { model: string }; to: { model: string } }
  | { type: "tool_use"; id: string; name: string; input: unknown };

export type Reply = {
  blocks?: Block[];
  stop?: string;
  // Pieces the text arrives in. Whole blocks unless given.
  chunk?: number;
  // An error status, sent instead of a stream.
  status?: number;
  errorType?: string;
  errorDetails?: Record<string, unknown>;
  headers?: Record<string, string>;
  // An error event after the blocks, where the stream would have ended.
  breaks?: string;
  // Never finishes.
  hangs?: boolean;
  model?: string;
};

export type ModelRequest = { body: Record<string, any>; headers: Headers }; // eslint-disable-line @typescript-eslint/no-explicit-any

export const text = (value: string): Block => ({ type: "text", text: value });
export const toolCall = (name: string, input: unknown, id = `toolu_${name}`): Block => ({ type: "tool_use", id, name, input });

const pieces = (value: string, size: number) => value.match(new RegExp(`[\\s\\S]{1,${size}}`, "g")) ?? [];

function* sse(reply: Reply, model: string) {
  const event = (data: { type: string } & Record<string, unknown>) => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`;
  yield event({
    type: "message_start",
    message: {
      id: "msg_1", type: "message", role: "assistant", model: reply.model ?? model, content: [], stop_reason: null, stop_sequence: null,
      usage: { input_tokens: 100, output_tokens: 1, cache_read_input_tokens: 4000, cache_creation_input_tokens: 0 },
    },
  });
  for (const [index, block] of (reply.blocks ?? []).entries()) {
    const start = block.type === "text" ? { type: "text", text: "" }
      : block.type === "tool_use" ? { ...block, input: {} }
        : block.type === "thinking" ? { type: "thinking", thinking: "", signature: "" } : block;
    yield event({ type: "content_block_start", index, content_block: start });
    const delta = (value: Record<string, unknown>) => event({ type: "content_block_delta", index, delta: value });
    if (block.type === "text") for (const piece of pieces(block.text, reply.chunk ?? 1e6)) yield delta({ type: "text_delta", text: piece });
    if (block.type === "tool_use") yield delta({ type: "input_json_delta", partial_json: JSON.stringify(block.input) });
    if (block.type === "thinking") yield delta({ type: "signature_delta", signature: block.signature });
    yield event({ type: "content_block_stop", index });
  }
  if (reply.hangs) return;
  if (reply.breaks) {
    yield event({ type: "error", error: { type: reply.breaks, message: "secret detail" } });
    return;
  }
  const calls = reply.blocks?.some((block) => block.type === "tool_use");
  yield event({ type: "message_delta", delta: { stop_reason: reply.stop ?? (calls ? "tool_use" : "end_turn"), stop_sequence: null }, usage: { output_tokens: 50 } });
  yield event({ type: "message_stop" });
}

function modelResponse(reply: Reply, model: string, signal?: AbortSignal | null): Response {
  if (reply.status) {
    return Response.json(
      { type: "error", error: { type: reply.errorType ?? "api_error", message: "secret detail", details: reply.errorDetails } },
      { status: reply.status, headers: { "x-should-retry": "false", ...reply.headers } },
    );
  }
  const encoder = new TextEncoder();
  const events = sse(reply, model);
  return new Response(new ReadableStream({
    start(controller) {
      signal?.addEventListener("abort", () => {
        try {
          controller.error(signal.reason);
        } catch {}
      });
    },
    pull(controller) {
      const next = events.next();
      if (!next.done) controller.enqueue(encoder.encode(next.value));
      else if (!reply.hangs) controller.close();
      else return new Promise(() => {});
    },
  }), { headers: { "content-type": "text/event-stream" } });
}

export const envelope = (data: unknown, meta: Record<string, unknown> = {}) =>
  Response.json({ ok: true, data, meta: { source: "db", as_of: "2026-12-25T11:00:00Z", stale: false, ...meta } });

export const failure = (status: number, code = "ERROR", headers: Record<string, string> = {}) =>
  Response.json({ ok: false, error: { code, message: "no", retryable: false } }, { status, headers });

type Handler = (url: URL, init: RequestInit) => Response | Promise<Response>;

export function fakeServices() {
  const replies: Reply[] = [];
  const asked: ModelRequest[] = [];
  const backendCalls: string[] = [];
  const signals: AbortSignal[] = [];
  const backend: Record<string, Handler> = { "/v1/assistant/turns": () => envelope({ remaining_today: 9 }) };

  // The Anthropic SDK refuses to start in anything that looks like a browser, which jsdom does.
  vi.stubGlobal("navigator", undefined);
  vi.stubGlobal("fetch", async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === "api.anthropic.com") {
      const body = JSON.parse(String(init.body));
      asked.push({ body, headers: new Headers(init.headers) });
      if (init.signal) signals.push(init.signal);
      const reply = replies.shift();
      if (!reply) throw new Error("The model was asked more often than the test expected");
      return modelResponse(reply, body.model, init.signal);
    }
    backendCalls.push(url.pathname + url.search);
    const handler = backend[url.pathname];
    if (!handler) throw new TypeError("fetch failed");
    return handler(url, init);
  });

  return {
    asked, backendCalls, signals,
    backend: (path: string, handler: Handler) => void (backend[path] = handler),
    model: (...script: Reply[]) => void replies.push(...script),
  };
}

export const question = (content: string): ChatMessage => ({ role: "user", content });

export function ask(messages: unknown, init: { signal?: AbortSignal; headers?: Record<string, string> } = {}): Request {
  return new Request("http://localhost:3000/api/ask", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:3000", host: "localhost:3000", "sec-fetch-site": "same-origin", ...init.headers },
    body: typeof messages === "string" ? messages : JSON.stringify({ messages }),
    signal: init.signal,
  });
}

export async function collect(response: Response) {
  const events: AssistantEvent[] = [];
  for await (const event of readEvents(response.body!)) events.push(event);
  const pick = <T extends AssistantEvent["type"]>(type: T) => events.filter((event): event is Extract<AssistantEvent, { type: T }> => event.type === type);
  return {
    events,
    text: pick("text").map((event) => event.text).join(""),
    statuses: pick("status").map((event) => event.text),
    cards: pick("cards").flatMap((event) => event.cards),
    last: events.at(-1),
  };
}
