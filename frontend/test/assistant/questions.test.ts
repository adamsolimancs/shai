import { describe, expect, it } from "vitest";

import { readError, readEvents, type ChatMessage } from "@/lib/assistant/protocol";
import { QUESTIONS } from "@/test/assistant/questions";

// Asks a running site every question and prints the answers. It costs money, so it runs only
// when told where the site is:
//   ASSISTANT_TEST_URL=http://localhost:3000 npx vitest run test/assistant/questions.test.ts
// The whole list is close to one visitor's daily limit. Raise the backend's limits to repeat it.
const site = process.env.ASSISTANT_TEST_URL;

async function ask(messages: ChatMessage[]): Promise<string> {
  const response = await fetch(new URL("/api/ask", site), {
    method: "POST",
    headers: { "content-type": "application/json", origin: new URL(site!).origin },
    body: JSON.stringify({ messages }),
  });
  if (!response.ok) {
    const error = await readError(response);
    if (error.code !== "visitor_limit" || !error.retryAfter || error.retryAfter > 60) throw new Error(error.message);
    await new Promise((resolve) => setTimeout(resolve, error.retryAfter! * 1000));
    return ask(messages);
  }
  let text = "";
  for await (const event of readEvents(response.body!)) {
    if (event.type === "text") text += event.text;
    if (event.type === "error") throw new Error(event.message);
  }
  return text;
}

describe.skipIf(!site)("the real assistant", () => {
  it.each(QUESTIONS)("$ask", { timeout: 150_000 }, async ({ ask: content, before = [], good, has = [], hasNot = [] }) => {
    const text = await ask([...before, { role: "user", content }]);
    process.stdout.write(`\nQ: ${content}\nA: ${text}\nGood: ${good}\n`);
    expect(text).not.toBe("");
    for (const pattern of has) expect(text).toMatch(pattern);
    for (const pattern of hasNot) expect(text).not.toMatch(pattern);
  });
});
