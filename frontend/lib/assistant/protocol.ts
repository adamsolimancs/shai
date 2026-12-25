// What POST /api/ask accepts and streams back. The browser imports this file, so nothing
// here may touch the server.

export type ChatRole = "user" | "assistant";
export type ChatMessage = { role: ChatRole; content: string };

// What one request may hold. The server refuses anything larger.
export const CHAT_LIMITS = {
  messages: 20,
  userChars: 1_000,
  assistantChars: 8_000,
  totalChars: 30_000,
} as const;

export const ASSISTANT_ERROR_CODES = [
  "disabled",
  "visitor_limit",
  "daily_limit",
  "busy",
  "unavailable",
  "refused",
  "invalid",
] as const;
export type AssistantErrorCode = (typeof ASSISTANT_ERROR_CODES)[number];

// `retryAfter` is in seconds. `message` is ready to show.
export type AssistantError = { code: AssistantErrorCode; message: string; retryAfter?: number };

type CardSide = { teamId: number | null; name: string; abbreviation: string; score: number | null };

// `href` is the exact address the answer links to.
export type AssistantCard =
  | { type: "player"; href: string; playerId: number; name: string; detail?: string }
  | { type: "team"; href: string; teamId: number; name: string; detail?: string }
  | {
      type: "game";
      href: string;
      gameId: string;
      date: string;
      // "Final", "Final/OT", "Q3 04:12", "Postponed". Empty before the game.
      status: string;
      startTime: string | null;
      away: CardSide;
      home: CardSide;
    }
  | { type: "story"; href: string; title: string; source: string; publishedAt: string | null; imageUrl: string | null }
  | { type: "video"; href: string; videoId: string; title: string; channel: string; publishedAt: string | null; thumbnailUrl: string | null };

export type AssistantEvent =
  | { type: "status"; text: string }
  // An address the text after it may link to. The page shows every other link as plain text.
  | { type: "link"; href: string }
  | { type: "text"; text: string }
  | { type: "cards"; cards: AssistantCard[] }
  | { type: "done" }
  | ({ type: "error" } & AssistantError);

export const encodeEvent = (event: AssistantEvent) => `${JSON.stringify(event)}\n`;

const EVENT_TYPES = new Set(["status", "link", "text", "cards", "done", "error"]);

function parseLine(line: string): AssistantEvent | null {
  if (!line.trim()) return null;
  try {
    const event: unknown = JSON.parse(line);
    // An event type added later must not break a page that is already open.
    return event && typeof event === "object" && EVENT_TYPES.has((event as { type?: string }).type ?? "")
      ? (event as AssistantEvent)
      : null;
  } catch {
    return null;
  }
}

// Reads the stream one event at a time, wherever the network happens to cut it. It just ends
// if the connection drops, so a reader that never saw "done" or "error" knows it was cut off.
export async function* readEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<AssistantEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let rest = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      rest += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const lines = rest.split("\n");
      rest = done ? "" : lines.pop()!;
      for (const line of lines) {
        const event = parseLine(line);
        if (event) yield event;
      }
      if (done) return;
    }
  } finally {
    // Leaving the loop early also tells the server to stop.
    await reader.cancel().catch(() => {});
  }
}

// The error a response carries when it failed before the stream began.
export async function readError(response: Response): Promise<AssistantError> {
  const body = (await response.json().catch(() => null)) as { error?: Partial<AssistantError> } | null;
  const error = body?.error;
  if (error?.message && ASSISTANT_ERROR_CODES.includes(error.code as AssistantErrorCode)) return error as AssistantError;
  return { code: "unavailable", message: "The assistant is not available right now. Try again in a minute." };
}

// The newest part of a conversation that fits in one request, starting with a question.
export function recentMessages(conversation: ChatMessage[]): ChatMessage[] {
  const kept: ChatMessage[] = [];
  let total = 0;
  for (const { role, content } of conversation.toReversed()) {
    const text = content.trim().slice(0, role === "user" ? CHAT_LIMITS.userChars : CHAT_LIMITS.assistantChars);
    if (!text) continue;
    total += text.length;
    if (kept.length === CHAT_LIMITS.messages || total > CHAT_LIMITS.totalChars) break;
    kept.unshift({ role, content: text });
  }
  const start = kept.findIndex((message) => message.role === "user");
  return start === -1 ? [] : kept.slice(start);
}
