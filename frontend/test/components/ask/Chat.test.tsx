import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { StrictMode, useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import Chat from "@/components/ask/Chat";
import type { AssistantEvent, ChatMessage } from "@/lib/assistant/protocol";

// The address bar, with the one thing Next adds to it: replaceState is heard by useSearchParams.
const address = vi.hoisted(() => ({ search: "", hear: new Set<() => void>() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(useSyncExternalStore(
    (heard) => { address.hear.add(heard); return () => address.hear.delete(heard); }, () => address.search,
  )),
}));
const goTo = (search: string) => { address.search = search; address.hear.forEach((heard) => heard()); };

type Asked = { messages: ChatMessage[]; signal: AbortSignal; send: (...events: AssistantEvent[]) => Promise<void>; end: () => Promise<void>; drop: () => Promise<void> };
let asked: Asked[];
let refusal: { status: number; body?: unknown } | "offline" | null;

const settle = () => act(async () => { for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve)); });

beforeEach(() => {
  asked = [];
  refusal = null;
  address.search = "";
  window.sessionStorage.clear();
  vi.stubGlobal("scrollBy", vi.fn());
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.spyOn(window.history, "replaceState").mockImplementation((_state, _title, url) => goTo(String(url).split("?")[1] ?? ""));
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start: (controller) => { stream = controller; } });
    const signal = init.signal!;
    signal.addEventListener("abort", () => stream.error(new DOMException("Aborted", "AbortError")));
    asked.push({
      ...(JSON.parse(String(init.body)) as { messages: ChatMessage[] }), signal,
      async send(...events) { for (const event of events) stream.enqueue(new TextEncoder().encode(`${JSON.stringify(event)}\n`)); await settle(); },
      async end() { stream.close(); await settle(); },
      async drop() { stream.error(new TypeError("network")); await settle(); },
    });
    if (refusal === "offline") throw new TypeError("Failed to fetch");
    if (refusal) return Response.json(refusal.body ?? {}, { status: refusal.status });
    return new Response(body, { headers: { "Content-Type": "application/x-ndjson" } });
  }));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const LEBRON = "/players/2544";
const open = async (search = "", mayAsk = true) => {
  address.search = search;
  const view = render(<StrictMode><Chat mayAsk={mayAsk} /></StrictMode>);
  await settle();
  return view;
};
const box = () => screen.getByRole<HTMLTextAreaElement>("textbox");
const ask = async (question: string) => {
  fireEvent.change(box(), { target: { value: question } });
  fireEvent.keyDown(box(), { key: "Enter" });
  await settle();
};
const answerFully = (text = "LeBron leads.") => asked.at(-1)!.send({ type: "text", text }, { type: "done" });

describe("arriving with a question", () => {
  it("asks once, even though React runs effects twice, and gives the chat an address", async () => {
    await open("q=Who+leads%3F");
    expect(asked.map(({ messages }) => messages)).toEqual([[{ role: "user", content: "Who leads?" }]]);
    expect(screen.getByRole("heading", { level: 1, name: "Who leads?" })).toBeInTheDocument();
    expect(address.search).toMatch(/^q=Who\+leads%3F&c=\w+$/);
  });

  it("leaves a question from another site in the box until the visitor asks it", async () => {
    await open("q=Who+leads%3F", false);
    expect(asked).toEqual([]);
    expect(box()).toHaveValue("Who leads?");
    fireEvent.keyDown(box(), { key: "Enter" });
    await settle();
    expect(asked.map(({ messages }) => messages)).toEqual([[{ role: "user", content: "Who leads?" }]]);
    expect(box()).toHaveValue("");
    expect(address.search).toMatch(/^q=Who\+leads%3F&c=\w+$/);
  });

  it("does not ask again after a refresh", async () => {
    const { unmount } = await open("q=Who+leads%3F");
    await answerFully();
    unmount();
    await open(address.search);
    expect(asked).toHaveLength(1);
    expect(screen.getByText("LeBron leads.")).toBeInTheDocument();
  });

  it("offers to try again, and does not ask by itself, after leaving in the middle", async () => {
    const { unmount } = await open("q=Who+leads%3F");
    await asked[0].send({ type: "text", text: "LeBron" });
    unmount();
    expect(asked[0].signal.aborted).toBe(true);
    await open(address.search);
    expect(asked).toHaveLength(1);
    expect(screen.getByText("LeBron")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await settle();
    expect(asked).toHaveLength(2);
  });

  it("asks a question whose chat is no longer kept, as when a link is shared", async () => {
    await open("q=Who+leads%3F&c=gone");
    expect(asked).toHaveLength(1);
  });

  it("starts another chat when the header sends a new question, and one with none for a new chat", async () => {
    await open("q=One");
    await answerFully();
    act(() => goTo("q=Two"));
    await settle();
    expect(asked.map(({ messages }) => messages.map(({ content }) => content))).toEqual([["One"], ["Two"]]);
    act(() => goTo(""));
    await settle();
    expect(asked[1].signal.aborted).toBe(true);
    expect(screen.getByRole("heading", { level: 1, name: "Ask a question about basketball" })).toBeInTheDocument();
  });

  it("asks nothing for an empty question", async () => {
    await open("q=+++");
    expect(asked).toHaveLength(0);
  });
});

describe("an answer", () => {
  it("shows what it is doing, then the text, then the cards", async () => {
    await open("q=Who+leads%3F");
    await asked[0].send({ type: "status", text: "Ranking player seasons" });
    expect(screen.getByRole("status")).toHaveTextContent("Ranking player seasons");
    await asked[0].send({ type: "link", href: LEBRON }, { type: "text", text: "**[LeBron](/players/2544)** le" });
    expect(screen.getByRole("link", { name: "LeBron" })).toHaveAttribute("href", LEBRON);
    // Pieces of an answer are not read out.
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    await asked[0].send({ type: "text", text: "ads." }, { type: "cards", cards: [{ type: "player", href: LEBRON, playerId: 2544, name: "LeBron James", detail: "LAL" }] }, { type: "done" });
    expect(within(screen.getByRole("complementary", { name: "In this answer" })).getByRole("link", { name: /LeBron James/ })).toHaveAttribute("href", LEBRON);
    expect(screen.getByRole("button", { name: "Copy answer" })).toBeInTheDocument();
  });

  it("carries the chat along with a follow-up, and keeps one h1", async () => {
    await open("q=Who+leads%3F");
    await answerFully();
    await ask("And in rebounds?");
    expect(asked[1].messages).toEqual([
      { role: "user", content: "Who leads?" }, { role: "assistant", content: "LeBron leads." }, { role: "user", content: "And in rebounds?" },
    ]);
    expect(box()).toHaveValue("");
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 2, name: "And in rebounds?" })).toBeInTheDocument();
  });

  it("stops when told to, keeps what there is, and sends it with the next question", async () => {
    await open("q=Who+leads%3F");
    await asked[0].send({ type: "text", text: "LeBron" });
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await settle();
    expect(asked[0].signal.aborted).toBe(true);
    expect(screen.getByText("You stopped this answer.")).toBeInTheDocument();
    expect(screen.getByText("LeBron")).toBeInTheDocument();
    await ask("Go on");
    expect(asked[1].messages.map(({ content }) => content)).toEqual(["Who leads?", "LeBron", "Go on"]);
  });
});

describe("the question box", () => {
  it("does not send while an answer is arriving or with an input method open, and Escape leaves the text", async () => {
    await open("q=Who+leads%3F");
    await ask("Too early");
    expect(asked).toHaveLength(1);
    expect(box()).toHaveValue("Too early");
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(box()).toHaveValue("Too early");
    await answerFully();
    fireEvent.keyDown(box(), { key: "Enter", isComposing: true });
    fireEvent.keyDown(box(), { key: "Enter", shiftKey: true });
    await settle();
    expect(asked).toHaveLength(1);
    fireEvent.keyDown(box(), { key: "Enter" });
    await settle();
    expect(asked).toHaveLength(2);
  });
});

describe("when something goes wrong", () => {
  const error = (code: string, retryAfter?: number) => ({ error: { code, message: `Message for ${code}.`, ...(retryAfter ? { retryAfter } : {}) } });

  it.each([
    ["disabled", 503, undefined, false, true], ["visitor_limit", 429, 30, "disabled", false], ["visitor_limit", 429, 50_000, false, true],
    ["daily_limit", 429, 50_000, false, true], ["busy", 503, undefined, true, false], ["unavailable", 503, undefined, true, false],
    ["refused", 400, undefined, false, false], ["invalid", 400, undefined, false, false],
  ] as const)("%s (%i, retry after %s)", async (code, status, retryAfter, retry, pages) => {
    refusal = { status, body: error(code, retryAfter) };
    await open("q=Who+leads%3F");
    expect(screen.getByText(`Message for ${code}.`, { selector: "p:not([role])" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(`Message for ${code}.`);
    const button = screen.queryByRole("button", { name: "Try again" });
    if (retry) expect(button)[retry === "disabled" ? "toBeDisabled" : "toBeEnabled"]();
    else expect(button).not.toBeInTheDocument();
    expect(Boolean(screen.queryByRole("link", { name: "Scores" }))).toBe(pages);
    if (retryAfter) expect(screen.getByText(/^You can ask again /)).toBeInTheDocument();
  });

  it("keeps the text when the connection drops, and asks the same again", async () => {
    await open("q=Who+leads%3F");
    await asked[0].send({ type: "text", text: "LeBron" });
    await asked[0].drop();
    expect(screen.getByText("LeBron")).toBeInTheDocument();
    expect(screen.getByText(/was cut off/, { selector: "p:not([role])" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await settle();
    expect(asked[1].messages).toEqual(asked[0].messages);
    expect(screen.queryByText("LeBron")).not.toBeInTheDocument();
  });

  it("treats a stream that just ends as a dropped one", async () => {
    await open("q=Who+leads%3F");
    await asked[0].send({ type: "text", text: "LeBron" });
    await asked[0].end();
    expect(screen.getByText(/was cut off/, { selector: "p:not([role])" })).toBeInTheDocument();
  });

  it("removes the text of an answer that was refused halfway", async () => {
    await open("q=Who+leads%3F");
    await asked[0].send({ type: "text", text: "Something bad" }, { type: "error", code: "refused", message: "Not that." });
    expect(screen.queryByText("Something bad")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Copy answer" })).not.toBeInTheDocument();
  });

  it("says when the site cannot be reached at all", async () => {
    refusal = "offline";
    await open("q=Who+leads%3F");
    expect(screen.getByText(/could not be reached/, { selector: "p:not([role])" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
  });
});

it("never draws a link that someone put into session storage", async () => {
  window.sessionStorage.setItem("shai-chats", JSON.stringify([{ id: "x", turns: [{
    question: "q", answer: "[a](javascript:alert(1)) [b](//evil.example) [c](/api/auth/signout) [d](/players/2544) <img src=x onerror=alert(1)>",
    links: ["javascript:alert(1)", "//evil.example", "/api/auth/signout", LEBRON], cards: [{ type: "player", href: "javascript:alert(1)", playerId: 1, name: "Evil" }], state: "answered",
  }] }]));
  const { container } = await open("q=q&c=x");
  const answer = container.querySelector("[data-answer]")!;
  expect([...answer.querySelectorAll("a")].map((link) => link.getAttribute("href"))).toEqual([LEBRON]);
  expect(container.querySelector("img")).toBeNull();
  expect(screen.queryByText("Evil")).not.toBeInTheDocument();
  expect(asked).toHaveLength(0);
});
