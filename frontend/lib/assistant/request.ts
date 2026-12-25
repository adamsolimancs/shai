import { CHAT_LIMITS, type ChatMessage } from "@/lib/assistant/protocol";

// Room for the longest conversation, even with every character written as a \u escape.
const MAX_BODY_BYTES = 200_000;

// The page is the only caller. Browsers always name the origin of a POST, and a page on
// another site cannot change that name or the host.
export function isSameOrigin(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return false;
  const origin = request.headers.get("origin");
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? new URL(request.url).host;
  try {
    return Boolean(origin) && new URL(origin!).host === host;
  } catch {
    return false;
  }
}

async function readBody(request: Request): Promise<string | null> {
  if (!request.body) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}

function toMessage(value: unknown): ChatMessage | null {
  if (!value || typeof value !== "object") return null;
  const { role, content } = value as Record<string, unknown>;
  if ((role !== "user" && role !== "assistant") || typeof content !== "string") return null;
  // Half of a surrogate pair is not valid text, and the API rejects it.
  const text = content.toWellFormed().trim();
  const limit = role === "user" ? CHAT_LIMITS.userChars : CHAT_LIMITS.assistantChars;
  return text && text.length <= limit ? { role, content: text } : null;
}

// The conversation in a request, or null when anything about it is wrong.
export async function readMessages(request: Request): Promise<ChatMessage[] | null> {
  let body: unknown;
  try {
    const text = await readBody(request);
    if (text === null) return null;
    body = JSON.parse(text);
  } catch {
    return null;
  }
  const raw = (body as { messages?: unknown } | null)?.messages;
  if (!Array.isArray(raw) || !raw.length || raw.length > CHAT_LIMITS.messages) return null;
  const messages = raw.map(toMessage);
  if (!messages.every((message) => message !== null)) return null;
  if (messages[0].role !== "user" || messages.at(-1)!.role !== "user") return null;
  const total = messages.reduce((sum, message) => sum + message.content.length, 0);
  return total <= CHAT_LIMITS.totalChars ? messages : null;
}
