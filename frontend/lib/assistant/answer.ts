import "server-only";

import Anthropic from "@anthropic-ai/sdk";

import { modelOptions } from "@/lib/assistant/config";
import { describeError, modelProblem, problem, TOO_LONG, TOO_SLOW } from "@/lib/assistant/errors";
import { LinkBook, LinkFilter } from "@/lib/assistant/links";
import { LAST_ROUND_NOTE, SYSTEM_PROMPT, todayNote } from "@/lib/assistant/prompt";
import type { AssistantError, AssistantEvent, ChatMessage } from "@/lib/assistant/protocol";
import { runTool, TOOL_DEFINITIONS, toolStatus, type ToolOutcome } from "@/lib/assistant/tools";

type Message = Anthropic.Beta.BetaMessage;
type MessageParam = Anthropic.Beta.BetaMessageParam;
type ToolUse = Anthropic.Beta.BetaToolUseBlock;

export const ANSWER_LIMITS = {
  toolRounds: 5,
  toolsPerRound: 8,
  // Thinking counts toward this as well as the text.
  outputTokens: 4_000,
  // What one question may read and write altogether. Visitors choose the questions, so without
  // this one could be made to cost many times what an ordinary one does.
  lookupChars: 48_000,
  lookupOutputTokens: 6_000,
  cards: 8,
  // After this long, answer with what is already known.
  wrapUpMs: 30_000,
  // The route may run for longer (see maxDuration), so there is time to say what happened.
  totalMs: 55_000,
};

// Some models say "Let me check that" before a lookup. Text is held until there is too much of
// it to be that, or until the reply turns out to be the answer.
const PREAMBLE_CHARS = 160;

function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

// When a second model took over halfway, what the first one was thinking or about to look up
// must not be sent back or run. The marker itself has to stay where it was.
function afterHandover(message: Message): { content: Anthropic.Beta.BetaContentBlockParam[]; calls: ToolUse[] } {
  const marker = message.content.findLastIndex((block) => block.type === "fallback");
  const left = new Set(["thinking", "redacted_thinking", "tool_use"]);
  return {
    content: message.content.filter((block, index) => index >= marker || !left.has(block.type)),
    calls: message.content.filter((block, index): block is ToolUse => index > marker && block.type === "tool_use"),
  };
}

function firstMessages(conversation: ChatMessage[]): MessageParam[] {
  const question = conversation.at(-1)!;
  return [
    ...conversation.slice(0, -1),
    { role: "user", content: [{ type: "text", text: todayNote() }, { type: "text", text: question.content }] },
  ];
}

// Answers one question, sending each piece as soon as it is safe to show. Always ends with
// "done" or "error", unless the visitor has left.
export async function answer(
  conversation: ChatMessage[],
  emit: (event: AssistantEvent) => void,
  visitor: AbortSignal,
  limits = ANSWER_LIMITS,
): Promise<void> {
  const started = Date.now();
  const deadline = AbortSignal.timeout(limits.totalMs);
  const signal = AbortSignal.any([visitor, deadline]);
  const options = modelOptions();
  const links = new LinkBook();
  const filter = new LinkFilter(links, (href) => emit({ type: "link", href }));
  const log = { model: options.model, served_by: options.model, rounds: 0, tools: 0, lookup_chars: 0, input: 0, cache_read: 0, cache_write: 0, output: 0 };

  let isFull = false;
  let spoke = false;
  const say = (text: string) => {
    if (!text) return;
    spoke ||= Boolean(text.trim());
    emit({ type: "text", text });
  };

  // One request to the model. Sends its text on as it arrives and returns the whole reply.
  async function ask(client: Anthropic, messages: MessageParam[], last: boolean): Promise<Message> {
    const stream = client.beta.messages.stream(
      {
        ...options,
        max_tokens: limits.outputTokens,
        system: [{ type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
        tools: TOOL_DEFINITIONS,
        messages,
        // Lookups are kept for the next round, except when there is none.
        ...(last ? { tool_choice: { type: "none" as const } } : { cache_control: { type: "ephemeral" as const } }),
      },
      { signal },
    );
    let held: string | null = last ? null : "";
    for await (const event of stream) {
      if (event.type !== "content_block_delta" || event.delta.type !== "text_delta") continue;
      if (held === null) {
        say(filter.push(event.delta.text));
      } else if ((held += event.delta.text).length > PREAMBLE_CHARS) {
        say(filter.push(held));
        held = null;
      }
    }
    const message = await stream.finalMessage();
    log.rounds += 1;
    log.served_by = message.model;
    log.input += message.usage.input_tokens;
    log.cache_read += message.usage.cache_read_input_tokens ?? 0;
    log.cache_write += message.usage.cache_creation_input_tokens ?? 0;
    log.output += message.usage.output_tokens;
    if (message.stop_reason === "tool_use") {
      if (held === null) say(`${filter.flush()}\n\n`);
    } else if (message.stop_reason !== "refusal") {
      say(filter.push(held ?? "") + filter.flush());
    }
    return message;
  }

  async function lookUp(calls: ToolUse[]): Promise<Anthropic.Beta.BetaToolResultBlockParam[]> {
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
      return { type: "tool_result", tool_use_id: calls[index].id, content, ...(isError ? { is_error: true } : {}) };
    });
  }

  async function converse(): Promise<AssistantError | null> {
    const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY?.trim(), maxRetries: 1, logLevel: "warn" });
    const messages = firstMessages(conversation);
    let last = false;
    while (true) {
      const message = await ask(client, messages, last);
      switch (message.stop_reason) {
        case "tool_use": {
          const { content, calls } = afterHandover(message);
          if (last || !calls.length) return problem("unavailable");
          const results = await lookUp(calls);
          last = isFull || log.rounds >= limits.toolRounds || log.output >= limits.lookupOutputTokens || Date.now() - started > limits.wrapUpMs;
          messages.push(
            { role: "assistant", content },
            { role: "user", content: last ? [...results, { type: "text", text: LAST_ROUND_NOTE }] : results },
          );
          emit({ type: "status", text: "Putting the answer together" });
          break;
        }
        case "end_turn":
        case "stop_sequence":
          return spoke ? null : problem("unavailable");
        case "refusal":
          return problem("refused");
        case "max_tokens":
        case "model_context_window_exceeded":
          return problem("unavailable", TOO_LONG);
        default:
          // Reasons that only features we do not use can give.
          console.error(`[assistant] unexpected stop: ${message.stop_reason}`);
          return problem("unavailable");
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
