import Anthropic from "@anthropic-ai/sdk";

import type { AssistantError, AssistantErrorCode } from "@/lib/assistant/protocol";

export const MESSAGES = {
  disabled: "The assistant is turned off right now. You can still search for any player or team.",
  visitor_limit: "You have asked a lot of questions in a short time. Take a break and try again later.",
  daily_limit: "The assistant has answered all the questions it can for today. It will be back tomorrow.",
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

// What to tell the visitor about a failed model request. An error that arrives in the middle of
// a stream has a type but no status, so the type is what decides.
export function modelProblem(error: unknown): AssistantError {
  if (error instanceof Anthropic.APIConnectionTimeoutError) return problem("unavailable", TOO_SLOW);
  if (!(error instanceof Anthropic.APIError)) return problem("unavailable");
  const { type } = error;
  if (type === "timeout_error" || error instanceof Anthropic.GatewayTimeoutError) return problem("unavailable", TOO_SLOW);
  // The month's spending limit is a 429 too, but waiting a minute does not lift it.
  if (error.errorCode === "enforced_spend_limit_reached") return problem("unavailable");
  if (
    type === "rate_limit_error" || type === "overloaded_error" ||
    error instanceof Anthropic.RateLimitError || error instanceof Anthropic.OverloadedError
  ) {
    return problem("busy", undefined, waitSeconds(error.headers?.get("retry-after")));
  }
  return problem("unavailable");
}

// Enough to find the cause in the logs. The API's own message can quote the request, so it stays out.
export function describeError(error: unknown): string {
  if (error instanceof Anthropic.APIError) {
    return [error.name, error.status, error.type, error.errorCode, error.requestID].filter(Boolean).join(" ");
  }
  return error instanceof Error ? error.name : "unknown error";
}
