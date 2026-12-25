import "server-only";

import type Anthropic from "@anthropic-ai/sdk";

const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
type Effort = (typeof EFFORTS)[number];

export const assistantEnabled = () => Boolean(process.env.ANTHROPIC_API_KEY?.trim());

export const assistantModel = () => process.env.ASSISTANT_MODEL?.trim() || "claude-opus-5-6";

function assistantEffort(): Effort {
  const value = process.env.ASSISTANT_EFFORT?.trim().toLowerCase();
  if (!value) return "low";
  if (EFFORTS.includes(value as Effort)) return value as Effort;
  console.warn(`[assistant] ASSISTANT_EFFORT must be one of ${EFFORTS.join(", ")}. Using low.`);
  return "low";
}

// Models that can hand a question their safety filter wrongly stopped to another model, inside
// the same request. Claude Haiku 5.5 cannot, and a model missing here just goes without.
const WITH_FALLBACKS = new Set(["claude-opus-5-6", "claude-opus-5-5"]);

type ModelOptions = Pick<Anthropic.Beta.MessageCreateParams, "model" | "output_config" | "fallbacks" | "betas">;

// The only place that knows one model from another. Neither default model accepts a
// temperature, a thinking budget or a forced tool call, so nothing sends those.
export function modelOptions(): ModelOptions {
  const model = assistantModel();
  return {
    model,
    output_config: { effort: assistantEffort() },
    ...(WITH_FALLBACKS.has(model) ? { fallbacks: "default" as const, betas: ["server-side-fallback-2026-07-01"] } : {}),
  };
}
