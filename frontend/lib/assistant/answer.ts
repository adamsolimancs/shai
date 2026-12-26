import "server-only";

import { fastTier, strongTier } from "@/lib/assistant/config";
import { problem, TOO_LONG, TOO_SLOW } from "@/lib/assistant/errors";
import { LinkBook, LinkFilter } from "@/lib/assistant/links";
import { describeError, ModelChat, modelProblem, type ModelReply, type ToolCall, type ToolResult, type Usage } from "@/lib/assistant/model";
import { HAND_OVER, LAST_ROUND_NOTE, SYSTEM_PROMPT, todayNote } from "@/lib/assistant/prompt";
import type { AssistantError, AssistantEvent, ChatMessage } from "@/lib/assistant/protocol";
import { runTool, TOOL_DEFINITIONS, toolStatus, type ToolOutcome } from "@/lib/assistant/tools";

export const ANSWER_LIMITS = {
  toolRounds: 5,
  // A question that still needs lookups after this many rounds is a hard one, whatever the fast
  // model made of it.
  fastRounds: 2,
  toolsPerRound: 8,
  // What one question may read and write altogether. Visitors choose the questions, so without
  // this one could be made to cost many times what an ordinary one does.
  lookupChars: 48_000,
  lookupOutputTokens: 8_000,
  cards: 8,
  // After this long, answer with what is already known.
  wrapUpMs: 30_000,
  // The route may run for longer (see maxDuration), so there is time to say what happened.
  totalMs: 55_000,
};

// Some models say "Let me check that" before a lookup and do not mark it as a remark. Such text
// is held until there is too much of it to be that, or until the reply turns out to be the answer.
const PREAMBLE_CHARS = 160;

function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

// Answers one question, sending each piece as soon as it is safe to show. Always ends with
// "done" or "error", unless the visitor has left.
export async function answer(
  conversation: ChatMessage[],
  emit: (event: AssistantEvent) => void,
  { signal: visitor, id }: { signal: AbortSignal; id: string | null },
  limits = ANSWER_LIMITS,
): Promise<void> {
  const started = Date.now();
  const deadline = AbortSignal.timeout(limits.totalMs);
  const signal = AbortSignal.any([visitor, deadline]);
  const strong = strongTier();
  let tier = fastTier();
  const links = new LinkBook();
  const filter = new LinkFilter(links, (href) => emit({ type: "link", href }));
  // `model` is the one that answered. Usage is kept for each, because their prices differ.
  const log = { model: tier.model, rounds: 0, tools: 0, lookup_chars: 0, usage: {} as Record<string, Usage> };

  let written = 0;
  let isFull = false;
  let spoke = false;
  const say = (text: string) => {
    if (!text) return;
    spoke ||= Boolean(text.trim());
    emit({ type: "text", text });
  };

  // One request to the model. Sends its text on as it arrives and returns the whole reply.
  async function ask(chat: ModelChat, mayCall: boolean): Promise<ModelReply> {
    let held: string | null = mayCall ? "" : null;
    const reply = await chat.ask({
      tier,
      tools: tier.model === strong.model ? TOOL_DEFINITIONS : [...TOOL_DEFINITIONS, HAND_OVER],
      mayCall,
      onText(text, isAnswer) {
        if (held === null) return say(filter.push(text));
        held += text;
        if (!isAnswer && held.length <= PREAMBLE_CHARS) return;
        say(filter.push(held));
        held = null;
      },
    });
    log.rounds += 1;
    written += reply.usage.output;
    const usage = (log.usage[tier.model] ??= { input: 0, cache_read: 0, cache_write: 0, output: 0 });
    for (const key of ["input", "cache_read", "cache_write", "output"] as const) usage[key] += reply.usage[key];
    if (reply.outcome === "calls") {
      if (held === null) say(`${filter.flush()}\n\n`);
    } else if (reply.outcome !== "refused") {
      say(filter.push(held ?? "") + filter.flush());
    }
    return reply;
  }

  async function lookUp(calls: ToolCall[]): Promise<ToolResult[]> {
    emit({ type: "status", text: toolStatus(calls[0].name, calls[0].input) });
    log.tools += calls.length;
    const outcomes = await untilAborted(
      Promise.all(calls.map((call, index): ToolOutcome | Promise<ToolOutcome> =>
        index < limits.toolsPerRound
          ? runTool(call.name, call.input, links)
          : { content: "Too many lookups at once. Ask for this one again if you still need it.", isError: true })),
      signal,
    );
    return outcomes.map((outcome, index) => {
      const fits = log.lookup_chars + outcome.content.length <= limits.lookupChars;
      if (fits) log.lookup_chars += outcome.content.length;
      else isFull = true;
      const { content, isError } = fits ? outcome : { content: "There was no room left for this one. Answer without it.", isError: true };
      return { id: calls[index].id, content: isError ? `Error: ${content}` : content };
    });
  }

  function handOver() {
    tier = strong;
    log.model = tier.model;
    emit({ type: "status", text: "Taking a closer look" });
  }

  async function converse(): Promise<AssistantError | null> {
    const chat = new ModelChat(SYSTEM_PROMPT, todayNote(), conversation, id, signal);
    let lookups = 0;
    let last = false;
    while (true) {
      const { outcome, calls, keep } = await ask(chat, !last);
      switch (outcome) {
        case "calls": {
          if (last) return problem("unavailable");
          if (tier !== strong && calls.some(({ name }) => name === HAND_OVER.name)) {
            // The strong model starts from what was looked up before this reply.
            handOver();
            break;
          }
          keep(await lookUp(calls));
          lookups += 1;
          last = isFull || lookups >= limits.toolRounds || written >= limits.lookupOutputTokens || Date.now() - started > limits.wrapUpMs;
          if (last) chat.tell(LAST_ROUND_NOTE);
          if (!last && tier !== strong && lookups >= limits.fastRounds) handOver();
          else emit({ type: "status", text: "Putting the answer together" });
          break;
        }
        case "answer":
          return spoke ? null : problem("unavailable");
        case "refused":
          return problem("refused");
        case "too_long":
          return problem("unavailable", TOO_LONG);
      }
    }
  }

  let failure: AssistantError | null = null;
  try {
    emit({ type: "status", text: "Reading your question" });
    failure = await converse();
  } catch (error) {
    if (deadline.aborted) failure = problem("unavailable", TOO_SLOW);
    else if (!visitor.aborted) {
      failure = modelProblem(error);
      console.error(`[assistant] ${describeError(error)}`);
    }
  }
  if (!visitor.aborted) {
    if (failure) {
      emit({ type: "error", ...failure });
    } else {
      const cards = filter.cards().slice(0, limits.cards);
      if (cards.length) emit({ type: "cards", cards });
      emit({ type: "done" });
    }
  }
  const outcome = visitor.aborted ? "left" : failure ? failure.code : "answered";
  console.info(`[assistant] ${JSON.stringify({ ...log, ms: Date.now() - started, outcome })}`);
}
