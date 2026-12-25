import { describe, expect, it } from "vitest";

import { CHAT_LIMITS, encodeEvent, readError, readEvents, recentMessages, type AssistantEvent, type ChatMessage } from "@/lib/assistant/protocol";

const EVENTS: AssistantEvent[] = [
  { type: "status", text: "Checking the standings" },
  { type: "text", text: "Nikola Jokić\nleads “all” 🏀" },
  { type: "done" },
];

function stream(bytes: Uint8Array, size: number, onCancel = () => {}) {
  let at = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (at >= bytes.length) return controller.close();
      controller.enqueue(bytes.slice(at, (at += size)));
    },
    cancel: onCancel,
  });
}

async function all(body: ReadableStream<Uint8Array>) {
  const events: AssistantEvent[] = [];
  for await (const event of readEvents(body)) events.push(event);
  return events;
}

describe("readEvents", () => {
  const bytes = new TextEncoder().encode(EVENTS.map(encodeEvent).join(""));

  it("reads the same events wherever the network cuts, even inside a letter", async () => {
    for (const size of [1, 2, 5, 17, 10_000]) expect(await all(stream(bytes, size))).toEqual(EVENTS);
  });

  it("reads a last line with no line break, and skips lines it does not know", async () => {
    const body = new TextEncoder().encode('\nnot json\n{"type":"later"}\n[1]\n{"type":"done"}');
    expect(await all(stream(body, 4))).toEqual([{ type: "done" }]);
  });

  it("cancels the stream when the reader stops early", async () => {
    let cancelled = false;
    for await (const event of readEvents(stream(bytes, 3, () => { cancelled = true; }))) {
      expect(event.type).toBe("status");
      break;
    }
    expect(cancelled).toBe(true);
  });
});

describe("readError", () => {
  it("reads the server's error, or explains a response that has none", async () => {
    const error = { code: "daily_limit", message: "Back tomorrow.", retryAfter: 60 };
    expect(await readError(Response.json({ error }, { status: 429 }))).toEqual(error);
    expect(await readError(new Response("<html>", { status: 502 }))).toMatchObject({ code: "unavailable" });
    expect(await readError(Response.json({ error: { code: "new_code", message: "x" } }))).toMatchObject({ code: "unavailable" });
  });
});

describe("recentMessages", () => {
  const user = (content: string): ChatMessage => ({ role: "user", content });
  const assistant = (content: string): ChatMessage => ({ role: "assistant", content });

  it("keeps the newest messages that fit and starts with a question", () => {
    const long = Array.from({ length: 30 }, (_, index) => (index % 2 ? assistant(`a${index}`) : user(`q${index}`))).concat(user("last"));
    const kept = recentMessages(long);
    expect(kept.length).toBeLessThanOrEqual(CHAT_LIMITS.messages);
    expect([kept[0].role, kept.at(-1)]).toEqual(["user", user("last")]);
  });

  it("drops empty messages, trims long ones and respects the total", () => {
    const answers = Array.from({ length: 6 }, () => [user("q"), assistant("a".repeat(9_000)), assistant(" ")]).flat();
    const kept = recentMessages([...answers, user("last")]);
    expect(kept.reduce((sum, message) => sum + message.content.length, 0)).toBeLessThanOrEqual(CHAT_LIMITS.totalChars);
    expect(kept.every((message) => message.content.length <= CHAT_LIMITS.assistantChars)).toBe(true);
    expect(recentMessages([assistant("Hello")])).toEqual([]);
  });
});
