import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import SearchCombobox, { type SearchSuggestion } from "@/components/SearchCombobox";

const push = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
}));

const suggestions: SearchSuggestion[] = [
  {
    type: "player",
    id: 2544,
    name: "LeBron James",
    subtitle: "LAL",
    url: "/players/2544",
  },
  {
    type: "team",
    id: 1610612747,
    name: "Los Angeles Lakers",
    subtitle: "LAL",
    url: "/teams/los-angeles-lakers",
  },
];

const successfulResponse = (data: SearchSuggestion[]) => ({
  ok: true,
  status: 200,
  json: async () => data,
});

describe("SearchCombobox", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    push.mockReset();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("waits for two characters and debounces suggestion requests", async () => {
    const fetchSpy = vi.fn(async () => successfulResponse(suggestions));
    vi.stubGlobal("fetch", fetchSpy);
    render(<SearchCombobox size="hero" />);

    const input = screen.getByRole("combobox", { name: /search players and teams/i });
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "l" } });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(screen.getByText(/type one more character/i)).toBeInTheDocument();

    fireEvent.change(input, { target: { value: "le" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(174);
    });
    expect(fetchSpy).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining("q=le&limit=8"),
      expect.any(Object),
    );
    expect(screen.getByRole("listbox", { name: /search suggestions/i })).toBeInTheDocument();
  });

  it("supports listbox keyboard navigation and canonical result URLs", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => successfulResponse(suggestions)));
    render(<SearchCombobox size="hero" />);

    const input = screen.getByRole("combobox", { name: /search players and teams/i });
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "la" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(175);
    });

    expect(input).toHaveAttribute("aria-expanded", "true");
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(2);
    expect(options[0]).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(options[1]).toHaveAttribute("aria-selected", "true");
    expect(input.getAttribute("aria-activedescendant")).toBe(options[1].id);

    fireEvent.keyDown(input, { key: "Enter" });
    expect(push).toHaveBeenCalledWith("/teams/los-angeles-lakers");
  });

  it("aborts an in-flight request when the query changes", async () => {
    let firstSignal: AbortSignal | undefined;
    const fetchSpy = vi
      .fn()
      .mockImplementationOnce((_url: string, init: RequestInit) => {
        firstSignal = init.signal as AbortSignal;
        return new Promise(() => undefined);
      })
      .mockResolvedValueOnce(successfulResponse([]));
    vi.stubGlobal("fetch", fetchSpy);
    render(<SearchCombobox size="hero" />);

    const input = screen.getByRole("combobox", { name: /search players and teams/i });
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "le" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(175);
    });
    expect(firstSignal?.aborted).toBe(false);

    fireEvent.change(input, { target: { value: "lebron" } });
    expect(firstSignal?.aborted).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(175);
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  const open = () => {
    render(<SearchCombobox size="hero" />);
    const input = screen.getByRole("combobox", { name: /search players and teams/i });
    fireEvent.focus(input);
    return input;
  };
  const type = async (input: HTMLElement, value: string) => {
    fireEvent.change(input, { target: { value } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(175);
    });
  };
  const selected = () => screen.getAllByRole("option").findIndex((option) => option.getAttribute("aria-selected") === "true");

  it("goes round the list with the arrows, and to its ends with Home and End", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => successfulResponse([...suggestions, { ...suggestions[0], id: 1629029, name: "Luka Dončić", url: "/players/1629029" }])));
    const input = open();
    await type(input, "la");
    const seen = ["ArrowUp", "ArrowDown", "End", "Home", "ArrowDown"].map((key) => {
      fireEvent.keyDown(input, { key });
      return selected();
    });
    expect(seen).toEqual([2, 0, 2, 0, 1]);
  });

  it("closes with Escape and opens again with an arrow", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => successfulResponse(suggestions)));
    const input = open();
    await type(input, "la");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(input).toHaveValue("la");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getByRole("listbox")).toBeInTheDocument();
  });

  it("follows the pointer and opens what it presses", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => successfulResponse(suggestions)));
    const input = open();
    await type(input, "la");
    fireEvent.mouseEnter(screen.getByRole("option", { name: /Lakers/ }));
    expect(selected()).toBe(1);
    fireEvent.mouseDown(screen.getByRole("option", { name: /LeBron James/ }));
    expect(push).toHaveBeenCalledWith("/players/2544");
    expect(input).toHaveValue("");
  });

  // Enter pressed before suggestions arrive, or while the backend is asleep.
  it.each([
    ["lakers", "/teams/los-angeles-lakers"],
    ["LAL", "/teams/los-angeles-lakers"],
    ["LeBron James", "/players/lebron-james"],
    ["Nikola Đurišić", "/players/nikola-durisic"],
    ["  Luka Dončić ", "/players/luka-doncic"],
    ["?!", null],
  ])("sends %j to %s without any suggestions", async (query, url) => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 502 })));
    const input = open();
    await type(input, query);
    fireEvent.submit(screen.getByRole("search"));
    expect(push.mock.calls).toEqual(url ? [[url]] : []);
  });

  it("says when suggestions failed, and when there are none", async () => {
    const fetchSpy = vi.fn(async (): Promise<unknown> => ({ ok: false, status: 502 }));
    vi.stubGlobal("fetch", fetchSpy);
    const input = open();
    await type(input, "le");
    expect(screen.getByText("Suggestions are unavailable. Press Enter to search players.")).toBeInTheDocument();
    fetchSpy.mockResolvedValue(successfulResponse([]));
    await type(input, "zzz");
    expect(screen.getByText("No matching players or teams.", { selector: "p" })).toBeInTheDocument();
  });

  it("never lets Enter open a suggestion for words that have since changed", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(successfulResponse(suggestions)).mockReturnValue(new Promise(() => undefined)));
    const input = open();
    await type(input, "le");
    fireEvent.change(input, { target: { value: "celtics" } });
    fireEvent.submit(screen.getByRole("search"));
    expect(push.mock.calls).toEqual([["/teams/boston-celtics"]]);
  });

  it("can be on the page twice without sharing an id, and says when the chosen page has opened", () => {
    const onNavigated = vi.fn();
    render(<><SearchCombobox size="hero" /><SearchCombobox size="dialog" onNavigated={onNavigated} /></>);
    const [first, second] = screen.getAllByRole("combobox", { name: "Search players and teams" });
    expect(first.id).not.toBe(second.id);
    fireEvent.change(second, { target: { value: "lakers" } });
    expect(onNavigated).not.toHaveBeenCalled();
    fireEvent.submit(screen.getAllByRole("search")[1]);
    expect(push.mock.calls).toEqual([["/teams/los-angeles-lakers"]]);
    expect(onNavigated).toHaveBeenCalledOnce();
  });
});
