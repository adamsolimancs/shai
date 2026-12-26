import "server-only";

// "none" works on GPT-6.1 Terra only: GPT-6.2 Sol rejects it.
const EFFORTS = ["none", "low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

// Which model answers, how hard it thinks, and the most it may write in one reply. Thinking
// counts toward that as well as the text.
export type Tier = { name: "fast" | "strong"; model: string; effort: Effort; outputTokens: number };

export const assistantEnabled = () => Boolean(process.env.OPENAI_API_KEY?.trim());

function effort(name: string, fallback: Effort): Effort {
  const value = process.env[name]?.trim().toLowerCase();
  if (!value) return fallback;
  if (EFFORTS.includes(value as Effort)) return value as Effort;
  console.warn(`[assistant] ${name} must be one of ${EFFORTS.join(", ")}. Using ${fallback}.`);
  return fallback;
}

// Every question starts with the fast model, which passes the hard ones to the strong one.
export const fastTier = (): Tier => ({
  name: "fast",
  model: process.env.ASSISTANT_MODEL?.trim() || "gpt-6.1-terra",
  effort: effort("ASSISTANT_EFFORT", "low"),
  outputTokens: 4_000,
});

export const strongTier = (): Tier => ({
  name: "strong",
  model: process.env.ASSISTANT_HARD_MODEL?.trim() || "gpt-6.2-sol",
  effort: effort("ASSISTANT_HARD_EFFORT", "medium"),
  outputTokens: 8_000,
});
