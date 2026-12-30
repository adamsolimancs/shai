import { describe, expect, it } from "vitest";

import { slateDate, slateDay, slateTitle } from "@/lib/slateNames";
import { groupByDate } from "@/lib/games";

const NEW_YORK = "America/New_York";
// Christmas: noon to 10:30 at night in New York.
const christmas = { date: "2026-12-25", first: "2026-12-25T17:00:00Z", last: "2026-12-26T03:30:00Z", hasScores: true };
// Seven to ten in the evening.
const evening = { date: "2026-12-27", first: "2026-12-28T00:00:00Z", last: "2026-12-28T03:00:00Z", hasScores: false };
const matinee = { date: "2026-12-27", first: "2026-12-27T18:00:00Z", last: "2026-12-27T20:30:00Z", hasScores: true };

describe("a day of games is named from where the visitor is", () => {
  it.each([
    ["still tonight at ten past midnight", christmas, "2026-12-26T05:10:00Z", NEW_YORK, "Tonight’s scores"],
    ["last night by breakfast", christmas, "2026-12-26T13:00:00Z", NEW_YORK, "Last night’s scores"],
    ["today in the afternoon", { ...christmas, hasScores: false }, "2026-12-25T16:00:00Z", NEW_YORK, "Today’s games"],
    ["a date once it is older", christmas, "2026-12-27T13:00:00Z", NEW_YORK, "Scores from Fri, Dec 25"],
    ["tonight", evening, "2026-12-27T20:00:00Z", NEW_YORK, "Tonight’s games"],
    ["tomorrow", evening, "2026-12-26T20:00:00Z", NEW_YORK, "Tomorrow’s games"],
    // After midnight the coming games are on the new day, whatever the last ones are called.
    ["today from midnight on, when they are that day's", evening, "2026-12-27T05:10:00Z", NEW_YORK, "Today’s games"],
    ["tonight when they start after midnight", { ...evening, first: "2026-12-28T00:00:00Z" }, "2026-12-27T20:00:00Z", "Europe/London", "Tonight’s games"],
    ["still tonight when they start after midnight and it is past midnight", evening, "2026-12-27T23:59:00Z", "Europe/Berlin", "Tonight’s games"],
    ["today while the first games are on in the afternoon", { ...christmas, hasScores: false }, "2026-12-25T17:30:00Z", NEW_YORK, "Today’s games"],
    ["a date when it is further off", evening, "2026-12-25T20:00:00Z", NEW_YORK, "Games on Sun, Dec 27"],
    ["yesterday when the last game was in the afternoon", matinee, "2026-12-28T15:00:00Z", NEW_YORK, "Yesterday’s scores"],
    // The night of the next ones is not over yet, but the game was in the afternoon.
    ["yesterday when the last game was in the afternoon and it is past midnight", matinee, "2026-12-28T05:30:00Z", NEW_YORK, "Yesterday’s scores"],
    ["today in the evening, when the last game was in the afternoon", matinee, "2026-12-28T01:00:00Z", NEW_YORK, "Today’s scores"],
    ["tonight past midnight when no tip-off time is known", { ...matinee, first: null, last: null }, "2026-12-28T05:30:00Z", NEW_YORK, "Tonight’s scores"],
    // It is ten past midnight in New York in the next three.
    ["the same evening in Los Angeles", christmas, "2026-12-26T05:10:00Z", "America/Los_Angeles", "Tonight’s scores"],
    ["the night before in London", christmas, "2026-12-26T05:10:00Z", "Europe/London", "Last night’s scores"],
    ["the day its last game was on in Tokyo, though the first was in the night before", christmas, "2026-12-26T05:10:00Z", "Asia/Tokyo", "Today’s scores"],
    ["a morning that is not over in Tokyo", { ...evening, hasScores: true }, "2026-12-28T05:10:00Z", "Asia/Tokyo", "Today’s scores"],
  ])("%s", (_, day, now, timeZone, title) => expect(slateTitle(day, new Date(now), timeZone)).toBe(title));

  it("can leave the date to the page around it", () => {
    expect(slateTitle(christmas, new Date("2026-12-28T13:00:00Z"), NEW_YORK, "Latest scores")).toBe("Latest scores");
    expect(slateTitle(christmas, new Date("2026-12-26T13:00:00Z"), NEW_YORK, "Latest scores")).toBe("Last night’s scores");
  });

  it("goes by the league's date when no tip-off time is known", () => {
    const unknown = { date: "2026-12-26", first: null, last: null, hasScores: false };
    expect(slateTitle(unknown, new Date("2026-12-26T15:00:00Z"), NEW_YORK)).toBe("Today’s games");
    expect(slateTitle({ ...unknown, hasScores: true }, new Date("2026-12-27T15:00:00Z"), NEW_YORK)).toBe("Last night’s scores");
  });

  it("dates a slate by the visitor's calendar", () => {
    const before = new Date("2026-12-27T05:00:00Z");
    expect(slateDate(evening, before, NEW_YORK)).toBe("Sun, Dec 27");
    expect(slateDate(evening, before, "Asia/Tokyo")).toBe("Mon, Dec 28");
  });
});

it("reads the first and last tip-off and skips placeholders", () => {
  const game = (id: string, start_time: string | null, status = "Scheduled") => ({ game_id: id, date: "2026-12-25", status, start_time, home_team_score: 101, away_team_score: 99 });
  const [slate] = groupByDate([game("1", "2026-12-26T03:30:00Z"), game("2", "2026-12-25T17:00:00Z", "Final"), game("3", "2026-12-25T00:00:00Z")], new Date("2026-12-26T05:10:00Z"));
  expect(slateDay(slate)).toEqual({ date: "2026-12-25", first: "2026-12-25T17:00:00.000Z", last: "2026-12-26T03:30:00.000Z", hasScores: true });
});
