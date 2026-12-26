import { vi } from "vitest";

import { readEvents, type AssistantEvent, type ChatMessage } from "@/lib/assistant/protocol";

import { modelStream, type Block, type StreamedReply } from "./modelStream.mjs";

// Stands in for both services the assistant calls: OpenAI's API, which streams scripted
// replies, and the ShAI backend, which answers from a table of paths.

export type Reply = StreamedReply & {
  // An error status, sent instead of a stream.
  status?: number;
  code?: string;
  errorType?: string;
  headers?: Record<string, string>;
};

export type ModelRequest = { body: Record<string, any>; headers: Headers }; // eslint-disable-line @typescript-eslint/no-explicit-any

export const text = (value: string, phase?: "commentary" | "final_answer"): Block => ({ type: "text", text: value, phase });
export const toolCall = (name: string, input: unknown, id = `call_${name}`): Block => ({ type: "call", id, name, input });

function modelResponse(reply: Reply, model: string, signal?: AbortSignal | null): Response {
  if (reply.status) {
    return Response.json(
      { error: { type: reply.errorType ?? "server_error", code: reply.code ?? null, message: "secret detail", param: null } },
      { status: reply.status, headers: { "x-should-retry": "false", ...reply.headers } },
    );
  }
  const encoder = new TextEncoder();
  const events = modelStream(reply, model);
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

  // The OpenAI SDK refuses to start in anything that looks like a browser, which jsdom does.
  vi.stubGlobal("navigator", undefined);
  vi.stubGlobal("fetch", async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === "api.openai.com") {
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
