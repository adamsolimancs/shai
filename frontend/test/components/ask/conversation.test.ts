import { beforeEach, describe, expect, it } from "vitest";

import {
  applyEvent, fail, isSafeAddress, loadConversation, newTurn, saveConversation, toMessages, toProblem, type Turn,
} from "@/components/ask/conversation";
import type { AssistantCard } from "@/lib/assistant/protocol";

const LEBRON = "/players/2544";
const player: AssistantCard = { type: "player", href: LEBRON, playerId: 2544, name: "LeBron James" };
const story: AssistantCard = { type: "story", href: "https://www.espn.com/a", title: "A", source: "ESPN", publishedAt: null, imageUrl: null };
const answered = (question: string, answer: string, more: Partial<Turn> = {}): Turn => ({ ...newTurn(question), status: "", answer, state: "answered", ...more });

beforeEach(() => window.sessionStorage.clear());

it.each([
  [LEBRON, true], ["/scores?date=2026-12-25", true], ["https://www.espn.com/a", true], ["http://a.example/", true],
  ["//evil.example", false], ["/\\evil.example", false], ["\\\\evil.example", false], ["/a\tb", false], ["/a b", false],
  ["/api/auth/signout", false], ["/api", false], ["javascript:alert(1)", false], ["JavaScript:alert(1)", false], ["data:text/html,x", false],
  ["https://user:pass@evil.example/", false], ["https://user@evil.example/", false], ["https://", false], ["", false], ["players/2544", false],
  [`/${"a".repeat(3_000)}`, false], [null, false], [[LEBRON], false],
])("isSafeAddress(%j) is %s", (href, safe) => {
  expect(isSafeAddress(href)).toBe(safe);
});

describe("applyEvent", () => {
  it("builds an answer, and only keeps cards for links that were announced", () => {
    const events = [
      { type: "status", text: "Finding the player" }, { type: "link", href: LEBRON }, { type: "link", href: LEBRON }, { type: "link", href: "javascript:x" },
      { type: "text", text: "LeBron " }, { type: "text", text: "leads." }, { type: "cards", cards: [player, story] }, { type: "done" },
    ] as const;
    const turn = events.reduce<Turn>((so, event) => applyEvent(so, { ...event } as Parameters<typeof applyEvent>[1]), newTurn("Who leads?"));
    expect(turn).toMatchObject({ answer: "LeBron leads.", status: "", links: [LEBRON], cards: [player], state: "answered" });
  });

  it("drops what came before a refusal, and keeps it for any other problem", () => {
    const partial = { ...newTurn("q"), answer: "Some of it", links: [LEBRON], cards: [player] };
    expect(applyEvent(partial, { type: "error", code: "refused", message: "no" })).toMatchObject({ answer: "", links: [], cards: [], state: "failed" });
    expect(applyEvent(partial, { type: "error", code: "busy", message: "wait" })).toMatchObject({ answer: "Some of it", links: [LEBRON], state: "failed" });
  });

  it("remembers when asking works again, not how long that was away", () => {
    expect(toProblem({ code: "busy", message: "wait", retryAfter: 30 }, 1_000)).toEqual({ code: "busy", message: "wait", retryAt: 31_000 });
    expect(toProblem({ code: "busy", message: "wait" }, 1_000)).not.toHaveProperty("retryAt");
  });
});

it("sends the questions that were answered, then the new one", () => {
  const failed = fail(newTurn("Lost"), { code: "unavailable", message: "no" });
  expect(toMessages([answered("One", "First"), failed, newTurn("Two")])).toEqual([
    { role: "user", content: "One" }, { role: "assistant", content: "First" }, { role: "user", content: "Two" },
  ]);
  expect(toMessages([])).toEqual([]);
});

describe("session storage", () => {
  const put = (value: unknown) => window.sessionStorage.setItem("shai-chats", typeof value === "string" ? value : JSON.stringify(value));
  const chat = (turn: object) => [{ id: "a", turns: [{ ...answered("q", "text"), ...turn }] }];

  it("gives back what was saved", () => {
    const saved = { id: "a", turns: [answered("q", "[LeBron](/players/2544)", { links: [LEBRON], cards: [player] })] };
    saveConversation(saved);
    expect(loadConversation("a")).toEqual(saved);
    expect(loadConversation("b")).toBeNull();
  });

  it("keeps the last ten chats, and one of each", () => {
    for (let index = 0; index < 12; index += 1) saveConversation({ id: `c${index}`, turns: [answered("q", "text")] });
    saveConversation({ id: "c11", turns: [answered("q", "newer")] });
    expect(loadConversation("c1")).toBeNull();
    expect(loadConversation("c2")).not.toBeNull();
    expect(loadConversation("c11")!.turns[0].answer).toBe("newer");
  });

  it("turns an answer that was cut off by leaving into one that can be tried again", () => {
    saveConversation({ id: "a", turns: [{ ...newTurn("q"), answer: "Half" }] });
    expect(loadConversation("a")!.turns[0]).toMatchObject({ answer: "Half", state: "failed", problem: { code: "dropped" } });
  });

  it("drops links and cards that lead somewhere unsafe", () => {
    const evil = ["javascript:alert(1)", "//evil.example", "/\\evil.example", "/api/auth/signout", 7, null];
    put(chat({
      links: [LEBRON, ...evil],
      cards: [
        player, { ...player, href: "javascript:alert(1)" }, { ...player, href: "/players/9" }, { ...player, playerId: "2544/../x" },
        { type: "game", href: LEBRON, gameId: "../../x", date: "", status: "", startTime: null, away: {}, home: {} }, { type: "iframe", href: LEBRON }, "x", null,
      ],
    }));
    expect(loadConversation("a")!.turns[0]).toMatchObject({ links: [LEBRON], cards: [player] });
  });

  it("drops a picture that is not a web address, and keeps the story", () => {
    put(chat({ links: [story.href], cards: [{ ...story, imageUrl: "javascript:alert(1)" }] }));
    expect(loadConversation("a")!.turns[0].cards).toEqual([story]);
  });

  it.each([
    ["not JSON", "{"], ["not a list", { id: "a" }], ["nothing", "null"], ["a chat without turns", [{ id: "a", turns: [] }]],
    ["turns of another shape", [{ id: "a", turns: [{ question: { evil: 1 } }] }]], ["an unknown state", chat({ state: "x" })],
    ["an unknown problem", chat({ state: "failed", problem: { code: "x", message: "y" } })], ["markup for text", chat({ answer: { __html: "x" } })],
  ])("ignores %s", (_, value) => {
    put(value);
    expect(loadConversation("a")).toBeNull();
    expect(() => saveConversation({ id: "b", turns: [answered("q", "text")] })).not.toThrow();
  });
});
