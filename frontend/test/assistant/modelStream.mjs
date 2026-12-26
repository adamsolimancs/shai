// What OpenAI's Responses API streams for one reply. Used by the unit tests (fakes.ts) and by
// the server that stands in for the API in the browser tests (e2e/openai.mjs).

/**
 * @typedef {{ type: "text", text: string, phase?: "commentary" | "final_answer" }
 *   | { type: "refusal", refusal: string }
 *   | { type: "reasoning", id: string }
 *   | { type: "call", id: string, name: string, input: unknown }} Block
 *
 * @typedef {object} StreamedReply
 * @property {Block[]} [blocks]
 * @property {string} [incomplete] Why the reply stopped early.
 * @property {string} [failed] The code of a failure the API reports as its result.
 * @property {number} [chunk] Letters in each piece of text. Whole blocks unless given.
 * @property {string} [breaks] The code of an error event after the blocks, where the stream would have ended.
 * @property {boolean} [ends] Ends after the blocks, without a result.
 * @property {boolean} [hangs] Never finishes.
 */

/** @param {string} value @param {number} size */
const pieces = (value, size) => value.match(new RegExp(`[\\s\\S]{1,${size}}`, "g")) ?? [];

/** @param {Block} block @param {number} index */
function item(block, index) {
  if (block.type === "reasoning") return { type: "reasoning", id: block.id, summary: [], encrypted_content: `sealed-${block.id}` };
  if (block.type === "call") {
    const json = typeof block.input === "string" ? block.input : JSON.stringify(block.input);
    return { type: "function_call", id: `fc_${index}`, call_id: block.id, name: block.name, arguments: json, status: "completed" };
  }
  const part = block.type === "refusal" ? { type: "refusal", refusal: block.refusal } : { type: "output_text", text: block.text, annotations: [], logprobs: [] };
  const phase = block.type === "text" && block.phase ? { phase: block.phase } : {};
  return { type: "message", id: `msg_${index}`, role: "assistant", status: "completed", content: [part], ...phase };
}

/** @param {StreamedReply} reply @param {string} model */
export function* modelStream(reply, model) {
  let sequence_number = 0;
  /** @param {string} type @param {Record<string, unknown>} data */
  const event = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: sequence_number++, ...data })}\n\n`;
  const output = (reply.blocks ?? []).map(item);
  const response = {
    id: "resp_1", object: "response", created_at: 1, model, status: "in_progress", error: null, incomplete_details: null, output: [],
    usage: null, parallel_tool_calls: true, store: false, tools: [],
  };
  yield event("response.created", { response });
  yield event("response.in_progress", { response });
  for (const [output_index, block] of (reply.blocks ?? []).entries()) {
    const done = output[output_index];
    const at = { output_index, item_id: done.id };
    const start = done.type === "message" ? { ...done, status: "in_progress", content: [] } : done.type === "function_call" ? { ...done, status: "in_progress", arguments: "" } : done;
    yield event("response.output_item.added", { output_index, item: start });
    if (block.type === "text") {
      for (const delta of pieces(block.text, reply.chunk ?? 1e6)) yield event("response.output_text.delta", { ...at, content_index: 0, delta, logprobs: [] });
    }
    if (block.type === "refusal") yield event("response.refusal.delta", { ...at, content_index: 0, delta: block.refusal });
    if (done.type === "function_call") yield event("response.function_call_arguments.delta", { ...at, delta: done.arguments });
    yield event("response.output_item.done", { output_index, item: done });
  }
  if (reply.hangs || reply.ends) return;
  if (reply.breaks) {
    yield event("error", { code: reply.breaks, message: "secret detail", param: null });
    return;
  }
  const status = reply.failed ? "failed" : reply.incomplete ? "incomplete" : "completed";
  yield event(`response.${status}`, {
    response: {
      ...response, status, output,
      error: reply.failed ? { code: reply.failed, message: "secret detail" } : null,
      incomplete_details: reply.incomplete ? { reason: reply.incomplete } : null,
      usage: {
        input_tokens: 4100, input_tokens_details: { cached_tokens: 3800, cache_write_tokens: 200 },
        output_tokens: 50, output_tokens_details: { reasoning_tokens: 10 }, total_tokens: 4150,
      },
    },
  });
}
