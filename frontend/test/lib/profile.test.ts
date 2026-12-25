import { describe, expect, it } from "vitest";

import { logOpponent, logResult, newestFirst } from "@/lib/gameLog";
import { ageOn, draftText, heightText, playerFacts } from "@/lib/profile";
import type { GameLogRow } from "@/lib/types";

describe("player facts", () => {
  it("counts a birthday only once it has happened", () => {
    expect(ageOn("1984-12-30", "2026-12-24")).toBe(41);
    expect(ageOn("1984-12-24T00:00:00", "2026-12-24")).toBe(42);
    expect(ageOn("unknown", "2026-12-24")).toBeNull();
  });

  it.each([
    [{ draft_year: 1984, draft_pick: "Round 1, Pick 3" }, "3rd pick, 1984"],
    [{ draft_year: 2014, draft_pick: "Round 2, Pick 41" }, "Round 2, pick 41, 2014"],
    [{ draft_year: 2018, draft_pick: "3" }, "3rd pick, 2018"],
    [{ draft_year: 2019, draft_pick: "Undrafted" }, "2019"],
    [{ draft_year: null, draft_pick: null }, null],
  ])("reads the draft from %o", (bio, text) => expect(draftText(bio)).toBe(text));

  it("writes heights the usual way", () => {
    expect(heightText("6-10")).toBe("6′10″");
    expect(heightText("tall")).toBeNull();
  });

  it("gives an age only to active players and leaves out what is unknown", () => {
    const info = { player_id: 1, display_name: "A", birthdate: "1963-02-17", from_year: 1984, to_year: 2002, roster_status: "Inactive" };
    expect(playerFacts(info, null, "2026-12-24")).toEqual([["Born", "Feb 17, 1963"], ["Played", "1984 to 2003"]]);
    expect(playerFacts({ ...info, roster_status: "Active", season_experience: 0 }, null, "2026-12-24")).toEqual([["Age", "63"], ["Experience", "Rookie"]]);
    expect(playerFacts(null, null, "2026-12-24")).toEqual([]);
  });
});

describe("game log rows", () => {
  it("finds the opponent in new and old rows", () => {
    expect(logOpponent({ matchup: "LAL vs. DEN", opponent_abbreviation: "DEN", is_home: true })).toEqual({ abbreviation: "DEN", isHome: true });
    expect(logOpponent({ matchup: "LAL @ MIN" })).toEqual({ abbreviation: "MIN", isHome: false });
    expect(logOpponent({ matchup: null })).toBeNull();
  });

  it("trusts the score over the letter, and shows nothing without either", () => {
    expect(logResult({ result: "L", team_score: 110, opponent_score: 132 })).toEqual({ won: false, score: "110-132" });
    expect(logResult({ result: "W" })).toEqual({ won: true, score: "" });
    expect(logResult({ result: null, team_score: null, opponent_score: null })).toBeNull();
  });

  it("sorts newest first", () => {
    const rows = ["2026-11-01", "2026-12-23", "2026-12-01"].map((game_date) => ({ game_id: game_date, game_date })) as GameLogRow[];
    expect(newestFirst(rows).map((row) => row.game_date)).toEqual(["2026-12-23", "2026-12-01", "2026-11-01"]);
  });
});
