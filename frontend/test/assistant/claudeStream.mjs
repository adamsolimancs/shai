// What the Claude API streams for one reply. Used by the unit tests (fakes.ts) and by the
// server that stands in for the API in the browser tests (e2e/claude.mjs).

/**
 * @typedef {{ type: "text", text: string }
 *   | { type: "thinking", thinking: string, signature: string }
 *   | { type: "fallback", from: { model: string }, to: { model: string } }
 *   | { type: "tool_use", id: string, name: string, input: unknown }} Block
 *
 * @typedef {object} StreamedReply
 * @property {Block[]} [blocks]
 * @property {string} [stop]
 * @property {number} [chunk] Letters in each piece of text. Whole blocks unless given.
 * @property {string} [breaks] An error event after the blocks, where the stream would have ended.
 * @property {boolean} [hangs] Never finishes.
 * @property {string} [model]
 */

/** @param {string} value @param {number} size */
const pieces = (value, size) => value.match(new RegExp(`[\\s\\S]{1,${size}}`, "g")) ?? [];

/** @param {{ type: string } & Record<string, unknown>} data */
const event = (data) => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`;

/** @param {StreamedReply} reply @param {string} model */
export function* claudeStream(reply, model) {
  yield event({
    type: "message_start",
    message: {
      id: "msg_1", type: "message", role: "assistant", model: reply.model ?? model, content: [], stop_reason: null, stop_sequence: null,
      usage: { input_tokens: 100, output_tokens: 1, cache_read_input_tokens: 4000, cache_creation_input_tokens: 0 },
    },
  });
  for (const [index, block] of (reply.blocks ?? []).entries()) {
    const start = block.type === "text" ? { type: "text", text: "" }
      : block.type === "tool_use" ? { ...block, input: {} }
        : block.type === "thinking" ? { type: "thinking", thinking: "", signature: "" } : block;
    yield event({ type: "content_block_start", index, content_block: start });
    /** @param {Record<string, unknown>} value */
    const delta = (value) => event({ type: "content_block_delta", index, delta: value });
    if (block.type === "text") for (const piece of pieces(block.text, reply.chunk ?? 1e6)) yield delta({ type: "text_delta", text: piece });
    if (block.type === "tool_use") yield delta({ type: "input_json_delta", partial_json: JSON.stringify(block.input) });
    if (block.type === "thinking") yield delta({ type: "signature_delta", signature: block.signature });
    yield event({ type: "content_block_stop", index });
  }
  if (reply.hangs) return;
  if (reply.breaks) {
    yield event({ type: "error", error: { type: reply.breaks, message: "secret detail" } });
    return;
  }
  const calls = reply.blocks?.some((block) => block.type === "tool_use");
  yield event({ type: "message_delta", delta: { stop_reason: reply.stop ?? (calls ? "tool_use" : "end_turn"), stop_sequence: null }, usage: { output_tokens: 50 } });
  yield event({ type: "message_stop" });
}
