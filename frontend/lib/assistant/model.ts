import "server-only";

import { createHash } from "node:crypto";
import OpenAI from "openai";
import { toResponseInputItems } from "openai/lib/responses/ResponseInputItems";

import type { Tier } from "@/lib/assistant/config";
import { problem, TOO_SLOW, waitSeconds } from "@/lib/assistant/errors";
import type { AssistantError, ChatMessage } from "@/lib/assistant/protocol";

// The only file that knows whose model this is. To use another provider, write this file again.

export type ToolDefinition = { name: string; description: string; schema: Record<string, unknown> };
export type ToolCall = { id: string; name: string; input: unknown };
export type ToolResult = { id: string; content: string };
export type Usage = { input: number; cache_read: number; cache_write: number; output: number };
export type ModelReply = {
  // "answer" when there is nothing more to do, "calls" when lookups are wanted first.
  outcome: "answer" | "calls" | "refused" | "too_long";
  calls: ToolCall[];
  usage: Usage;
  // Adds this reply to the conversation, with what its lookups found.
  keep: (results: ToolResult[]) => void;
};

type Ask = {
  tier: Tier;
  tools: ToolDefinition[];
  // False when no more lookups are allowed. The tools stay listed, or the cached part would change.
  mayCall: boolean;
  // Text as it arrives. `isAnswer` is true when the model says that this is its answer, and false
  // when it does not say, so the text may be a remark before a lookup.
  onText: (text: string, isAnswer: boolean) => void;
};

// Reasons the API gives for stopping a question that breaks its usage policies.
const POLICY = new Set(["invalid_prompt", "bio_policy", "misalignment_policy_violation"]);

// These are 429s too, but waiting a minute does not lift them.
const OUT_OF_MONEY = new Set([
  "credit_balance_exhausted", "insufficient_quota", "organization_spend_limit_exceeded", "project_spend_limit_exceeded",
  "api_key_spend_limit_exceeded", "organization_usage_limit_exceeded",
]);
const BUSY = new Set(["rate_limit_exceeded", "rate_limit_error", "slow_down", "server_is_overloaded"]);

function readArguments(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    // The lookup then refuses it and tells the model why.
    return undefined;
  }
}

export class ModelChat {
  private readonly client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY?.trim(), maxRetries: 1, logLevel: "warn" });
  // Only ever added to. The API reuses the longest beginning it has seen before, and drops the
  // model's thinking when anything before it has changed.
  private readonly input: OpenAI.Responses.ResponseInput;
  private readonly visitor: string | undefined;

  // `visitor` is the anonymous id that rate limits use. Hashed again, it lets OpenAI block one
  // person who misuses the assistant, and not the whole site.
  constructor(system: string, note: string, conversation: ChatMessage[], visitor: string | null, private readonly signal: AbortSignal) {
    const question = conversation.at(-1)!;
    this.visitor = visitor ? createHash("sha256").update(`assistant:v1:${visitor}`).digest("hex") : undefined;
    this.input = [
      // The mark ends the part that is the same for everyone. Without it, only a question that
      // was asked before in the same words would find anything to reuse. It cannot go on
      // `instructions`, which newer models put last.
      { role: "developer", content: [{ type: "input_text", text: system, prompt_cache_breakpoint: { mode: "explicit" } }] },
      ...conversation.slice(0, -1).map(({ role, content }) => ({ role, content })),
      { role: "user", content: [{ type: "input_text", text: note }, { type: "input_text", text: question.content }] },
    ];
  }

  tell(note: string) {
    this.input.push({ role: "developer", content: note });
  }

  async ask({ tier, tools, mayCall, onText }: Ask): Promise<ModelReply> {
    const stream = await this.client.responses.create(
      {
        model: tier.model,
        reasoning: { effort: tier.effort },
        max_output_tokens: tier.outputTokens,
        input: this.input,
        // Not strict, because strict schemas cannot leave a field out. Every input is checked before it is used.
        tools: tools.map(({ name, description, schema }) => ({ type: "function" as const, name, description, parameters: schema, strict: false })),
        tool_choice: mayCall ? "auto" : "none",
        // OpenAI keeps no copy to read back. The conversation lives in the visitor's own tab.
        store: false,
        ...(this.visitor ? { safety_identifier: this.visitor } : {}),
        stream: true,
      },
      { signal: this.signal },
    );

    let response: OpenAI.Responses.Response | undefined;
    let phase: string | null | undefined;
    let spoke = false;
    let remarks = "";
    for await (const event of stream) {
      if (event.type === "response.output_item.added" && event.item.type === "message") phase = event.item.phase;
      else if (event.type === "response.output_text.delta") {
        if (phase === "commentary") {
          remarks += event.delta;
        } else {
          spoke = true;
          onText(event.delta, phase === "final_answer");
        }
      } else if (event.type === "response.completed" || event.type === "response.incomplete" || event.type === "response.failed") {
        response = event.response;
      }
    }
    if (!response) throw new OpenAI.OpenAIError("The stream ended without a result");

    const { output, status, error, incomplete_details: incomplete, usage } = response;
    const { cached_tokens: cache_read = 0, cache_write_tokens: cache_write = 0 } = usage?.input_tokens_details ?? {};
    const reply = {
      calls: [] as ToolCall[],
      usage: { input: (usage?.input_tokens ?? 0) - cache_read - cache_write, cache_read, cache_write, output: usage?.output_tokens ?? 0 },
      keep: (results: ToolResult[]) => {
        this.input.push(
          ...toResponseInputItems(output),
          ...results.map(({ id, content }) => ({ type: "function_call_output" as const, call_id: id, output: content })),
        );
      },
    };
    const refused = output.some((item) => item.type === "message" && item.content.some((part) => part.type === "refusal"));
    if (refused || incomplete?.reason === "content_filter" || POLICY.has(error?.code ?? "")) return { ...reply, outcome: "refused" };
    if (incomplete?.reason === "max_output_tokens") return { ...reply, outcome: "too_long" };
    if (status !== "completed") {
      throw new OpenAI.APIError(undefined, { code: error?.code ?? incomplete?.reason ?? status ?? "unknown" }, undefined, undefined);
    }
    // Only a finished reply gets here, so a lookup that was cut off is never run.
    reply.calls = output.flatMap((item) =>
      item.type === "function_call" ? [{ id: item.call_id, name: item.name, input: readArguments(item.arguments) }] : []);
    if (reply.calls.length) return { ...reply, outcome: "calls" };
    // It called everything a remark, so the remark is the answer.
    if (!spoke && remarks) onText(remarks, true);
    return { ...reply, outcome: "answer" };
  }
}

// What to tell the visitor about a failed request. An error that arrives in the middle of a
// stream has a code but no status, so the code is looked at first.
export function modelProblem(error: unknown): AssistantError {
  if (error instanceof OpenAI.APIConnectionTimeoutError) return problem("unavailable", TOO_SLOW);
  if (!(error instanceof OpenAI.APIError)) return problem("unavailable");
  const names = [error.code, error.type].filter((name) => typeof name === "string");
  if (names.some((name) => POLICY.has(name))) return problem("refused");
  if (names.some((name) => OUT_OF_MONEY.has(name))) return problem("unavailable");
  if (error instanceof OpenAI.RateLimitError || names.some((name) => BUSY.has(name))) {
    return problem("busy", undefined, waitSeconds(error.headers?.get("retry-after")));
  }
  return problem("unavailable");
}

// Enough to find the cause in the logs. The API's own message can quote the request, so it stays out.
export function describeError(error: unknown): string {
  if (error instanceof OpenAI.APIError) return [error.name, error.status, error.type, error.code, error.requestID].filter(Boolean).join(" ");
  return error instanceof Error ? error.name : "unknown error";
}
