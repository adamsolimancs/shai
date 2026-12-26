import { answer } from "@/lib/assistant/answer";
import { assistantEnabled } from "@/lib/assistant/config";
import { problem } from "@/lib/assistant/errors";
import { encodeEvent, type AssistantError, type AssistantErrorCode, type AssistantEvent } from "@/lib/assistant/protocol";
import { isSameOrigin, readMessages } from "@/lib/assistant/request";
import { takeTurn } from "@/lib/assistant/turns";
import { visitorReader } from "@/lib/backendHeaders";

// Answers a question from the search bar or the chat. See lib/assistant/protocol.ts for what
// goes in and what comes back.
//
// Up to 10 seconds to count the question (turns.ts) and 55 to answer it (answer.ts), with some
// to spare. vercel.json lets this route hear that a visitor has left, so it stops paying.
export const maxDuration = 75;

const STATUS: Record<AssistantErrorCode, number> = {
  invalid: 400,
  visitor_limit: 429,
  daily_limit: 429,
  busy: 429,
  refused: 422,
  disabled: 503,
  unavailable: 503,
};

function fail(error: AssistantError, status = STATUS[error.code]): Response {
  const headers = new Headers({ "Cache-Control": "no-store" });
  if (error.retryAfter) headers.set("Retry-After", String(error.retryAfter));
  return Response.json({ error }, { status, headers });
}

export async function POST(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return fail(problem("invalid", "Questions can only be asked from this site."), 403);
  if (!assistantEnabled()) return fail(problem("disabled"));
  const messages = await readMessages(request);
  if (!messages) return fail(problem("invalid"));
  // Last, because it uses up one of the visitor's questions.
  const refusal = await takeTurn(request.signal);
  if (refusal) return fail(refusal);
  const { visitor: id } = await visitorReader();

  const encoder = new TextEncoder();
  const closed = new AbortController();
  const visitor = AbortSignal.any([request.signal, closed.signal]);
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (event: AssistantEvent) => {
        if (!visitor.aborted) controller.enqueue(encoder.encode(encodeEvent(event)));
      };
      await answer(messages, emit, { signal: visitor, id });
      if (!closed.signal.aborted) controller.close();
    },
    cancel() {
      closed.abort();
    },
  });
  return new Response(body, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      // Asks a proxy in front of the site not to hold the stream back.
      "X-Accel-Buffering": "no",
    },
  });
}
