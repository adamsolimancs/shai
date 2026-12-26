import type { AssistantError, AssistantErrorCode } from "@/lib/assistant/protocol";

export const MESSAGES = {
  disabled: "The assistant is turned off right now. You can still search for any player or team.",
  visitor_limit: "You have asked a lot of questions in a short time. Take a break and try again later.",
  daily_limit: "The assistant has answered all the questions it can for today.",
  busy: "The assistant is busy. Try again in a minute.",
  unavailable: "The assistant is not available right now. Try again in a few minutes.",
  refused: "The assistant can't help with that one. Try asking about basketball in another way.",
  invalid: "That question could not be read. Try a shorter one, or start a new chat.",
} as const satisfies Record<AssistantErrorCode, string>;

export const TOO_SLOW = "That took too long to answer. Try again, or ask something narrower.";
export const TOO_LONG = "That answer got too long to finish. Try asking something narrower.";

export const problem = (code: AssistantErrorCode, message: string = MESSAGES[code], retryAfter?: number): AssistantError =>
  retryAfter ? { code, message, retryAfter } : { code, message };

// A wait in whole seconds from a Retry-After header, when it holds one.
export function waitSeconds(value: string | null | undefined): number | undefined {
  return value && /^\d{1,6}$/.test(value) && Number(value) > 0 ? Number(value) : undefined;
}
