import { act, fireEvent, render, screen } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import SearchCombobox, { type SearchSuggestion } from "@/components/SearchCombobox";

const push = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
}));

const LEBRON: SearchSuggestion = { type: "player", id: 2544, name: "LeBron James", subtitle: "LAL", url: "/players/2544", match: "prefix" };
const LAKERS: SearchSuggestion = { type: "team", id: 1610612747, name: "Los Angeles Lakers", subtitle: "LAL", url: "/teams/los-angeles-lakers", match: "word" };
const LUKA: SearchSuggestion = { type: "player", id: 1629029, name: "Luka Dončić", subtitle: "LAL", url: "/players/1629029", match: "prefix" };

const successfulResponse = (data: SearchSuggestion[]) => ({ ok: true, status: 200, json: async () => data });
const failedResponse = { ok: false, status: 502 };
const never = new Promise(() => undefined);

// Answers for each name that is looked up. Anything else finds nothing.
const names = (found: Record<string, SearchSuggestion[]>) => {
  const spy = vi.fn(async (url: string) => successfulResponse(found[new URL(url, "https://shai.example").searchParams.get("q")!] ?? []));
  vi.stubGlobal("fetch", spy);
  return spy;
};
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const open = (assistant = true) => {
  render(<SearchCombobox size="hero" assistant={assistant} />);
  const input = screen.getByRole<HTMLInputElement>("combobox");
  fireEvent.focus(input);
  return input;
};
const change = (input: HTMLInputElement, value: string) => {
  fireEvent.change(input, { target: { value } });
  input.setSelectionRange(value.length, value.length);
};
const type = async (input: HTMLInputElement, value: string) => { change(input, value); await wait(175); };
// React works out a changed selection from the keys and the pointer, on the field in focus.
const select = (input: HTMLInputElement, from: number, to: number) => {
  input.focus();
  input.setSelectionRange(from, to);
  fireEvent.keyUp(input);
};
const press = (element: HTMLElement) => { fireEvent.mouseDown(element); fireEvent.mouseUp(screen.getAllByRole("search")[0]); };
const enter = () => fireEvent.submit(screen.getByRole("search"));
const rows = () => screen.queryAllByRole("option").map((option) => option.textContent);
const selected = () => screen.getAllByRole("option").findIndex((option) => option.getAttribute("aria-selected") === "true");
const completion = () => document.querySelector("[data-completion]")?.lastElementChild?.textContent ?? null;

beforeEach(() => {
  vi.useFakeTimers();
  push.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("looking names up", () => {
  it("waits for two characters and debounces requests", async () => {
    const fetchSpy = names({ zo: [] });
    const input = open();
    change(input, "z");
    await wait(300);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(screen.getByText(/type one more character/i)).toBeInTheDocument();

    change(input, "zo");
    await wait(174);
    expect(fetchSpy).not.toHaveBeenCalled();
    await wait(1);
    expect(fetchSpy.mock.calls).toEqual([[expect.stringContaining("q=zo&limit=6"), expect.any(Object)]]);
  });

  it("aborts an in-flight request when the text changes", async () => {
    const signals: AbortSignal[] = [];
    vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => { signals.push(init.signal!); return never; }));
    const input = open();
    await type(input, "kaw");
    expect(signals.map(({ aborted }) => aborted)).toEqual([false]);
    change(input, "kawhi");
    expect(signals[0].aborted).toBe(true);
    await wait(175);
    expect(signals).toHaveLength(2);
  });
});

describe("the list", () => {
  it("says where each line goes: names first, then the question", async () => {
    names({ lak: [LAKERS, LEBRON] });
    const input = open();
    await type(input, "lak");
    expect(input).toHaveAttribute("aria-expanded", "true");
    expect(rows()).toEqual([expect.stringMatching(/Los Angeles Lakers.*Team/), expect.stringMatching(/LeBron James.*Player, LAL/), "Ask ShAI: lakAnswer"]);
    expect(selected()).toBe(0);
  });

  it("puts the question first when it is one, and opens the chat with it", async () => {
    names({});
    const input = open();
    await type(input, "who leads the league in assists");
    expect(rows()[0]).toBe("Ask ShAI: who leads the league in assistsAnswer");
    enter();
    expect(push.mock.calls).toEqual([["/ask?q=who+leads+the+league+in+assists"]]);
  });

  it("goes round with the arrows, and Enter opens the highlighted line", async () => {
    names({ lu: [LUKA, LAKERS] });
    const input = open();
    await type(input, "lu");
    const seen = ["ArrowUp", "ArrowDown", "ArrowDown"].map((key) => { fireEvent.keyDown(input, { key }); return selected(); });
    expect(seen).toEqual([2, 0, 1]);
    expect(input.getAttribute("aria-activedescendant")).toBe(screen.getAllByRole("option")[1].id);
    enter();
    expect(push).toHaveBeenCalledWith("/teams/los-angeles-lakers");
  });

  it("leaves Home and End to the text", async () => {
    names({ lu: [LUKA, LAKERS] });
    const input = open();
    await type(input, "lu");
    expect(["Home", "End"].map((key) => fireEvent.keyDown(input, { key }))).toEqual([true, true]);
    expect(selected()).toBe(0);
  });

  it("closes with Escape without losing the text, and opens again with an arrow", async () => {
    names({ lu: [LUKA] });
    const input = open();
    await type(input, "lu");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(input).toHaveValue("lu");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getByRole("listbox")).toBeInTheDocument();
  });

  it("follows the pointer once it moves, and opens what it presses", async () => {
    names({ lu: [LUKA, LAKERS] });
    const input = open();
    await type(input, "lu");
    // A list that opens under a resting pointer must not change what Enter does.
    fireEvent.mouseEnter(screen.getByRole("option", { name: /Lakers/ }));
    expect(selected()).toBe(0);
    fireEvent.mouseMove(screen.getByRole("option", { name: /Lakers/ }));
    expect(selected()).toBe(1);
    press(screen.getByRole("option", { name: /Luka/ }));
    expect(push).toHaveBeenCalledWith("/players/1629029");
    expect(input).toHaveValue("");
  });
});

describe("completing a name", () => {
  it.each(["Tab", "ArrowRight"])("%s takes the rest of the name", async (key) => {
    names({ lebr: [LEBRON], "LeBron James": [{ ...LEBRON, match: "exact" }], "lebron James": [{ ...LEBRON, match: "exact" }] });
    const input = open();
    expect(input).toHaveAttribute("aria-autocomplete", "both");
    await type(input, "lebr");
    expect(completion()).toBe("on James");
    expect(input).toHaveValue("lebr");
    expect(fireEvent.keyDown(input, { key })).toBe(false);
    expect(input.value.toLowerCase()).toBe("lebron james");
    expect(completion()).toBeNull();
    // Nothing left to take, so Tab moves the focus on.
    expect(fireEvent.keyDown(input, { key: "Tab" })).toBe(true);
  });

  it("lets Backspace remove what was typed, not what was offered", async () => {
    names({ lebr: [LEBRON], leb: [LEBRON] });
    const input = open();
    await type(input, "lebr");
    expect(fireEvent.keyDown(input, { key: "Backspace" })).toBe(true);
    await type(input, "leb");
    expect(input).toHaveValue("leb");
    expect(completion()).toBe("ron James");
  });

  it("offers nothing with the cursor inside the text, while a word is being composed, or with Shift held", async () => {
    names({ lebr: [LEBRON] });
    const input = open();
    await type(input, "lebr");
    expect(fireEvent.keyDown(input, { key: "Tab", shiftKey: true })).toBe(true);
    select(input, 1, 1);
    expect(completion()).toBeNull();
    expect(fireEvent.keyDown(input, { key: "ArrowRight" })).toBe(true);
    select(input, 0, 4);
    expect(completion()).toBeNull();
    select(input, 4, 4);
    expect(completion()).toBe("on James");
    fireEvent.compositionStart(input);
    expect(completion()).toBeNull();
    expect(fireEvent.keyDown(input, { key: "Tab", isComposing: true })).toBe(true);
  });
});

describe("Enter before the names are here", () => {
  it("waits for them, shows that it does, and opens the page once", async () => {
    let answer!: (value: unknown) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise((resolve) => { answer = resolve; })));
    const input = open();
    change(input, "wembanyama");
    enter();
    expect(push).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Ask or search" })).toHaveAttribute("aria-busy", "true");
    await wait(0);
    answer(successfulResponse([{ ...LEBRON, id: 1641705, name: "Victor Wembanyama", url: "/players/1641705", match: "word" }]));
    await wait(0);
    expect(push.mock.calls).toEqual([["/players/1641705"]]);
  });

  it("sends a clear question, and a team it knows, at once", () => {
    vi.stubGlobal("fetch", vi.fn(() => never));
    const input = open();
    change(input, "why is a three pointer worth three?");
    enter();
    change(input, "lakers");
    enter();
    expect(push.mock.calls).toEqual([["/ask?q=why+is+a+three+pointer+worth+three%3F"], ["/teams/los-angeles-lakers"]]);
  });

  it("goes nowhere if the text changes or Escape is pressed while it waits", async () => {
    let answer!: (value: unknown) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise((resolve) => { answer = resolve; })));
    const input = open();
    change(input, "embiid");
    enter();
    await wait(0);
    fireEvent.keyDown(input, { key: "Escape" });
    answer(successfulResponse([{ ...LEBRON, name: "Joel Embiid", url: "/players/203954", match: "word" }]));
    await wait(3_000);
    expect(push).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Ask or search" })).toHaveAttribute("aria-busy", "false");
  });

  // The names never come: the backend is asleep or says no.
  it.each([
    ["lakers", "/teams/los-angeles-lakers"],
    ["LAL", "/teams/los-angeles-lakers"],
    ["Nikola Đurišić", "/players/nikola-durisic"],
    ["?!", null],
  ])("opens %j as %s when names cannot be looked up", async (query, url) => {
    vi.stubGlobal("fetch", vi.fn(async () => failedResponse));
    const input = open(false);
    await type(input, query);
    enter();
    await wait(2_500);
    expect(push.mock.calls).toEqual(url ? [[url]] : []);
  });

  it("says so when names cannot be looked up", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => failedResponse));
    await type(open(), "jokic");
    expect(screen.getByText("Names can’t be looked up right now.", { selector: "p" })).toBeInTheDocument();
  });

  it("never opens a name for words that have since changed", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(successfulResponse([LUKA])).mockReturnValue(never));
    const input = open();
    await type(input, "luk");
    change(input, "celtics");
    enter();
    expect(push.mock.calls).toEqual([["/teams/boston-celtics"]]);
  });
});

describe("without the assistant", () => {
  it("only looks for players and teams", async () => {
    names({ lak: [LAKERS] });
    const input = open(false);
    expect(input).toHaveAccessibleName("Search players and teams");
    await type(input, "lak");
    expect(rows()).toEqual([expect.stringContaining("Los Angeles Lakers")]);
  });

  it("says a question matches nothing, and offers pages instead of guessing", async () => {
    names({});
    const input = open(false);
    await type(input, "who leads the league in scoring");
    expect(screen.getByText(/No player or team matches that/, { selector: "p" })).toBeInTheDocument();
    expect(screen.getAllByRole("option").every((option) => option.getAttribute("aria-selected") === "false")).toBe(true);
    enter();
    await wait(2_500);
    expect(push).not.toHaveBeenCalled();
    press(screen.getByRole("option", { name: /Scores/ }));
    expect(push.mock.calls).toEqual([["/scores"]]);
  });

  it("still says so when the button is pressed, which takes the focus out of the field", async () => {
    names({});
    const input = open(false);
    input.focus();
    await type(input, "who leads the league in scoring");
    act(() => screen.getByRole("button", { name: /search/i }).focus());
    expect(screen.queryByText(/No player or team matches that/, { selector: "p" })).not.toBeInTheDocument();
    enter();
    await wait(2_500);
    expect(input).toHaveFocus();
    expect(screen.getByText(/No player or team matches that/, { selector: "p" })).toBeInTheDocument();
  });
});

it("can be on the page twice without sharing an id, and says when the chosen page has opened", () => {
  const onNavigated = vi.fn();
  render(<><SearchCombobox size="hero" assistant /><SearchCombobox size="dialog" assistant onNavigated={onNavigated} /></>);
  const [first, second] = screen.getAllByRole("combobox", { name: "Search or ask a question" });
  expect(first.id).not.toBe(second.id);
  fireEvent.change(second, { target: { value: "lakers" } });
  expect(onNavigated).not.toHaveBeenCalled();
  fireEvent.submit(screen.getAllByRole("search")[1]);
  expect(push.mock.calls).toEqual([["/teams/los-angeles-lakers"]]);
  expect(onNavigated).toHaveBeenCalledOnce();
});

describe("the typed questions", () => {
  const hint = () => document.querySelector("[data-hint]");

  it("show only in an empty field that nobody is using", async () => {
    names({});
    render(<SearchCombobox size="hero" assistant hints={["Who won last night?"]} />);
    const input = screen.getByRole<HTMLInputElement>("combobox");
    expect(hint()).toHaveTextContent("Who won last night?");
    // Two texts would lie on top of each other.
    expect(input.getAttribute("placeholder")?.trim()).toBe("");
    fireEvent.focus(input);
    expect(hint()).toBeNull();
    expect(input).toHaveAttribute("placeholder", "Ask a question or type a name");
    await type(input, "leb");
    fireEvent.blur(input);
    expect(hint()).toBeNull();
    change(input, "");
    expect(hint()).not.toBeNull();
  });

  it("are not in the dialog, where the field is in use from the start", () => {
    render(<SearchCombobox size="dialog" assistant />);
    expect(hint()).toBeNull();
    expect(screen.getByRole("button", { name: "Search" })).toBeInTheDocument();
  });
});

it("puts the cursor in the field when the box around it is pressed", () => {
  render(<SearchCombobox size="hero" assistant />);
  fireEvent.mouseDown(screen.getByText(/or search the site/i));
  expect(screen.getByRole("combobox")).toHaveFocus();
});

describe("before the page is live", () => {
  const box = <SearchCombobox size="hero" assistant hints={["Who won last night?"]} />;
  const hydrate = async (early: (input: HTMLInputElement) => void) => {
    const container = document.body.appendChild(document.createElement("div"));
    container.innerHTML = renderToString(box);
    const input = container.querySelector("input")!;
    early(input);
    const root = await act(async () => hydrateRoot(container, box));
    return { input, leave: () => { act(() => root.unmount()); container.remove(); } };
  };

  it("takes over what was typed", async () => {
    names({ lebron: [LEBRON] });
    const { input, leave } = await hydrate((field) => { field.focus(); field.value = "lebron"; });
    expect(input).toHaveValue("lebron");
    expect(document.querySelector("[data-hint]")).toBeNull();
    await wait(175);
    expect(rows()[0]).toContain("LeBron James");
    enter();
    expect(push).toHaveBeenCalledWith("/players/2544");
    leave();
  });

  it("clears the example out of the way of somebody who has only just clicked", async () => {
    const { leave } = await hydrate((field) => field.focus());
    expect(document.querySelector("[data-hint]")).toBeNull();
    leave();
  });

  it("leaves the example alone when nobody has touched the field", async () => {
    const { leave } = await hydrate(() => undefined);
    expect(document.querySelector("[data-hint]")).toHaveTextContent("Who won last night?");
    leave();
  });
});
