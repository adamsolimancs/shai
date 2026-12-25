import * as z from "zod/mini";

import {
  ASSISTANT_ERROR_CODES, recentMessages, type AssistantCard, type AssistantError, type AssistantEvent, type ChatMessage,
} from "@/lib/assistant/protocol";

// One chat as the page holds it, and how it is kept for a refresh or the back button.

export type Problem = {
  // "dropped" is ours: the answer stopped coming without a word from the server.
  code: AssistantError["code"] | "dropped";
  message: string;
  // When it makes sense to try again, in milliseconds since 1970.
  retryAt?: number;
};

export type Turn = {
  question: string;
  // What it is doing right now. Empty while text is arriving.
  status: string;
  answer: string;
  // The only addresses the answer may link to, announced by the server for this answer.
  links: string[];
  cards: AssistantCard[];
  state: "answering" | "answered" | "stopped" | "failed";
  problem?: Problem;
};

export type Conversation = { id: string; turns: Turn[] };

export const EMPTY: Conversation = { id: "", turns: [] };
export const newTurn = (question: string): Turn => ({
  question, status: "Reading your question", answer: "", links: [], cards: [], state: "answering",
});

const MAX_ADDRESS = 2_000;

// A page of this site, or a web address. Anything else, "javascript:" and "//host" above all,
// is never a link, whoever says it is one.
export function isSafeAddress(href: unknown): href is string {
  if (typeof href !== "string" || href.length > MAX_ADDRESS || /[\s\\\p{Cc}]/u.test(href)) return false;
  if (href.startsWith("/")) return !href.startsWith("//") && !/^\/api(\/|$)/.test(href);
  if (!/^https?:\/\//.test(href) || !URL.canParse(href)) return false;
  const { username, password } = new URL(href);
  return !username && !password;
}

export const isSitePath = (href: string) => href.startsWith("/");

export const dropped = (message = "This answer was cut off before it was finished."): Problem => ({ code: "dropped", message });

export function toProblem({ code, message, retryAfter }: AssistantError, now = Date.now()): Problem {
  return retryAfter ? { code, message, retryAt: now + retryAfter * 1_000 } : { code, message };
}

export function fail(turn: Turn, problem: Problem): Turn {
  // What came before a refusal is not an answer anyone should keep.
  const rest = problem.code === "refused" ? { answer: "", links: [], cards: [] } : {};
  return { ...turn, ...rest, status: "", state: "failed", problem };
}

export function applyEvent(turn: Turn, event: AssistantEvent): Turn {
  switch (event.type) {
    case "status":
      return { ...turn, status: event.text };
    case "link":
      return isSafeAddress(event.href) && !turn.links.includes(event.href) ? { ...turn, links: [...turn.links, event.href] } : turn;
    case "text":
      return { ...turn, status: "", answer: turn.answer + event.text };
    case "cards":
      return { ...turn, cards: event.cards.filter((card) => turn.links.includes(card.href)) };
    case "done":
      return { ...turn, status: "", state: "answered" };
    case "error":
      return fail(turn, toProblem(event));
  }
}

// What to send: every question that got an answer, then the new one.
export function toMessages(turns: Turn[]): ChatMessage[] {
  const question = turns.at(-1);
  if (!question) return [];
  const answered = turns.slice(0, -1).filter((turn) => turn.answer.trim());
  return recentMessages([
    ...answered.flatMap((turn): ChatMessage[] => [{ role: "user", content: turn.question }, { role: "assistant", content: turn.answer }]),
    { role: "user", content: question.question },
  ]);
}

// ---- Keeping it ----

const KEY = "shai-chats";
const MAX_CHATS = 10;

const text = z.string();
const maybeText = z.nullable(z.string());
const href = z.string().check(z.refine(isSafeAddress));
const picture = z.catch(z.nullable(z.string().check(z.refine((value) => isSafeAddress(value) && !isSitePath(value)))), null);
const side = z.object({ teamId: z.nullable(z.number()), name: text, abbreviation: text, score: z.nullable(z.number()) });
const card = z.discriminatedUnion("type", [
  z.object({ type: z.literal("player"), href, playerId: z.int(), name: text, detail: z.optional(text) }),
  z.object({ type: z.literal("team"), href, teamId: z.int(), name: text, detail: z.optional(text) }),
  z.object({ type: z.literal("game"), href, gameId: z.string().check(z.regex(/^\d{10}$/)), date: text, status: text, startTime: maybeText, away: side, home: side }),
  z.object({ type: z.literal("story"), href, title: text, source: text, publishedAt: maybeText, imageUrl: picture }),
  z.object({ type: z.literal("video"), href, videoId: text, title: text, channel: text, publishedAt: maybeText, thumbnailUrl: picture }),
]);
const turn = z.object({
  question: text,
  answer: text,
  links: z.array(z.unknown()),
  cards: z.array(z.unknown()),
  state: z.enum(["answering", "answered", "stopped", "failed"]),
  problem: z.optional(z.object({ code: z.enum([...ASSISTANT_ERROR_CODES, "dropped"]), message: text, retryAt: z.optional(z.number()) })),
});
const conversation = z.object({ id: z.string().check(z.minLength(1)), turns: z.array(turn).check(z.minLength(1)) });

function restoreTurn(saved: z.infer<typeof turn>): Turn {
  const links = saved.links.filter(isSafeAddress);
  const cards = saved.cards.flatMap((value): AssistantCard[] => {
    const read = card.safeParse(value);
    return read.success && links.includes(read.data.href) ? [read.data] : [];
  });
  const restored: Turn = { ...saved, status: "", links, cards };
  // It was still being written when the page was left.
  return saved.state === "answering" ? fail(restored, dropped()) : restored;
}

function readAll(): unknown[] {
  try {
    const saved: unknown = JSON.parse(window.sessionStorage.getItem(KEY) ?? "[]");
    return Array.isArray(saved) ? saved : [];
  } catch {
    return []; // Storage is blocked, or holds something else.
  }
}

// Anything on this site, or a person with the console open, can write to session storage. So
// what comes out is checked like a stranger's.
export function loadConversation(id: string): Conversation | null {
  const saved = readAll().find((value) => (value as { id?: unknown } | null)?.id === id);
  const read = conversation.safeParse(saved);
  return read.success ? { id, turns: read.data.turns.map(restoreTurn) } : null;
}

export function saveConversation(chat: Conversation) {
  if (!chat.id) return;
  const others = readAll().filter((value) => (value as { id?: unknown } | null)?.id !== chat.id);
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify([...others, chat].slice(-MAX_CHATS)));
  } catch {
    // Full or blocked. The chat still works until the page is left.
  }
}
