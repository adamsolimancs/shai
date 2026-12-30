import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import MyTeam, { type TeamBrief } from "@/components/teams/MyTeam";

const KEY = "shai-my-team";
const [LAKERS, CELTICS] = [1610612747, 1610612738];
const briefs: TeamBrief[] = [{
  id: LAKERS, record: "18-12", place: "3rd in the West", streak: "Won 2",
  last: { gameId: "0022600422", date: "2026-12-23", text: "Beat Celtics 110-102", won: true },
  next: { date: "2026-12-25", start: null, text: "at Nuggets" },
}];

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.restoreAllMocks());

const pick = (id: number) => fireEvent.change(screen.getByLabelText("Follow a team"), { target: { value: String(id) } });

describe("MyTeam", () => {
  it("remembers the team, and lets it be changed", () => {
    render(<MyTeam briefs={briefs} />);
    pick(LAKERS);
    expect(screen.getByRole("link", { name: "Los Angeles Lakers" })).toHaveAttribute("href", "/teams/los-angeles-lakers");
    expect(screen.getByText("18-12, 3rd in the West")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Beat Celtics 110-102" })).toHaveAttribute("href", "/boxscore/0022600422");
    expect(screen.getByText(/at Nuggets, Fri, Dec 25/)).toHaveTextContent("Time to be set");
    expect(window.localStorage.getItem(KEY)).toBe(String(LAKERS));

    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    expect(screen.getByLabelText("Follow a team")).toHaveValue(String(LAKERS));
    pick(CELTICS);
    // Nothing is known about them yet, so only the name shows.
    expect(screen.getByRole("link", { name: "Boston Celtics" })).toBeInTheDocument();
    expect(screen.queryByText("Streak")).not.toBeInTheDocument();
  });

  it("does not lose a game between its tip-off and its score", () => {
    render(<MyTeam briefs={[{ ...briefs[0], awaiting: { date: "2026-12-24", text: "vs Jazz" } }]} />);
    pick(LAKERS);
    expect(screen.getByText("Awaiting score").nextElementSibling).toHaveTextContent("vs Jazz, Dec 24");
  });

  it("keeps two open tabs in step", () => {
    render(<MyTeam briefs={briefs} />);
    act(() => {
      window.localStorage.setItem(KEY, String(CELTICS));
      window.dispatchEvent(new StorageEvent("storage", { key: KEY }));
    });
    expect(screen.getByRole("link", { name: "Boston Celtics" })).toBeInTheDocument();
  });

  it("asks again when the saved team makes no sense", () => {
    window.localStorage.setItem(KEY, "sonics");
    render(<MyTeam briefs={briefs} />);
    expect(screen.getByLabelText("Follow a team")).toBeInTheDocument();
  });

  it("follows a team for this visit when the browser blocks storage", () => {
    const denied = () => { throw new DOMException("Denied", "SecurityError"); };
    vi.spyOn(window.localStorage, "getItem").mockImplementation(denied);
    vi.spyOn(window.localStorage, "setItem").mockImplementation(denied);
    render(<MyTeam briefs={briefs} />);
    pick(LAKERS);
    expect(screen.getByRole("link", { name: "Los Angeles Lakers" })).toBeInTheDocument();
  });
});
