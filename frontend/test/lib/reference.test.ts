import { describe, expect, it } from "vitest";

import { addDays, daysBetween, easternDate, formatDate, isIsoDate, leagueToday, relativeDay, weekOf } from "@/lib/dates";
import { clockMinutes, decimal, gamesBack, initials, madeAttempted, ordinal, percent, signed, winPct } from "@/lib/format";
import { isSeason, pickSeason, pickSeasonType, seasonForGameDate, seasonsThrough } from "@/lib/seasons";
import { TEAMS, isCurrentIdentity, teamFromSlug, teamNameFor } from "@/lib/teams";

describe("dates", () => {
  it("keeps a game on its own calendar day in every time zone", () => {
    expect(formatDate("2026-12-21", "full")).toBe("Monday, December 21, 2026");
    expect(formatDate("2026-12-21T00:00:00Z", "short")).toBe("Dec 21");
    expect(formatDate("garbage")).toBe("");
  });
  it("uses New York for today", () => {
    expect(easternDate(new Date("2026-12-24T04:30:00Z"))).toBe("2026-12-23");
    expect(easternDate(new Date("2026-07-24T04:30:00Z"))).toBe("2026-07-24");
  });

  it.each([
    // Ten past midnight in New York.
    ["2026-12-26T05:10:00Z", "America/New_York", "2026-12-26"],
    ["2026-12-26T05:10:00Z", "America/Los_Angeles", "2026-12-25"],
    ["2026-12-26T05:10:00Z", "Pacific/Honolulu", "2026-12-25"],
    ["2026-12-26T05:10:00Z", "Europe/London", "2026-12-26"],
    // Two in the afternoon of the 26th in Tokyo, where Christmas evening's games were on that morning.
    ["2026-12-26T05:10:00Z", "Asia/Tokyo", "2026-12-25"],
    ["2026-12-25T15:10:00Z", "Asia/Tokyo", "2026-12-25"],
    ["2026-12-26T15:10:00Z", "Asia/Tokyo", "2026-12-26"],
  ])("at %s in %s, the games of today are the league's %s", (now, timeZone, date) => {
    expect(leagueToday(new Date(now), timeZone)).toBe(date);
  });
  it("does calendar arithmetic", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-08", 1)).toBe("2026-03-09");
    expect(daysBetween("2026-12-22", "2026-12-24")).toBe(2);
    expect(weekOf("2026-12-24")[0]).toBe("2026-12-20");
    expect(weekOf("2026-12-24")[6]).toBe("2026-12-26");
    expect(relativeDay("2026-12-23", "2026-12-24")).toBe("yesterday");
    expect(relativeDay("2026-12-22", "2026-12-24")).toBeNull();
  });
  it.each([["2026-12-24", true], ["2026-02-30", false], ["2026-1-2", false], [undefined, false], [["2026-12-24"], false]])(
    "validates %s", (value, expected) => expect(isIsoDate(value)).toBe(expected));
});

describe("seasons", () => {
  it("places the 2020 bubble Finals in 2019-20", () => {
    expect(seasonForGameDate("2020-10-11")).toBe("2019-20");
    expect(seasonForGameDate("2020-12-22")).toBe("2020-21");
    expect(seasonForGameDate("2026-06-10")).toBe("2025-26");
  });
  it("only accepts real, supported seasons", () => {
    expect(isSeason("1999-00")).toBe(true);
    expect(isSeason("2024-26")).toBe(false);
    expect(pickSeason("2015-16", "2026-27")).toBe("2015-16");
    for (const bad of ["1980-81", "2030-31", "abc", undefined]) expect(pickSeason(bad, "2026-27")).toBe("2026-27");
    expect(pickSeasonType("playoffs")).toBe("Playoffs");
    expect(seasonsThrough("2026-27")).toHaveLength(31);
  });
});

describe("formatting", () => {
  it("writes numbers the way a box score does", () => {
    expect(winPct(0.783)).toBe(".783");
    expect(winPct(1)).toBe("1.000");
    expect(percent(0.479)).toBe("47.9");
    expect(signed(5)).toBe("+5");
    expect(signed(-5)).toBe("−5");
    expect(signed(-0.01, 1)).toBe("0.0");
    expect(gamesBack(0)).toBe("–");
    expect(gamesBack(2.5)).toBe("2.5");
    expect(madeAttempted(9, 17)).toBe("9-17");
    expect(madeAttempted(9, null)).toBe("–");
    expect([1, 2, 3, 4, 11, 12, 21].map(ordinal)).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "21st"]);
    expect(initials("Shai Gilgeous-Alexander")).toBe("SG");
  });
  it("rounds halves up, as the league does", () => {
    // 2,052 rebounds in 80 games.
    expect([25.65, 1.005, 0.25, 30, 0].map((value) => decimal(value))).toEqual(["25.7", "1.0", "0.3", "30.0", "0.0"]);
    expect(decimal(-1.25)).toBe("-1.3");
    expect(decimal(1e-9)).toBe("0.0");
    expect(percent(0.4565)).toBe("45.7");
    expect(percent(0.4785)).toBe("47.9");
    expect(decimal(null)).toBe("–");
    // 39-41 is .4875 and 3-77 is .0375, which binary fractions hold a little too low.
    expect([39 / 80, 3 / 80, 64 / 82, 1, 0].map((value) => winPct(value))).toEqual([".488", ".038", ".780", "1.000", ".000"]);
  });
  it.each([["37:11", "37:11"], ["37.000000:11", "37:11"], ["PT37M11.00S", "37:11"], ["34.0", "34"], ["", "–"], [null, "–"]])(
    "reads minutes from %s", (value, expected) => expect(clockMinutes(value)).toBe(expected));
});

describe("teams", () => {
  const channel = (value: number) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((index) => channel(parseInt(hex.slice(index, index + 2), 16) / 255));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: string, b: string) => {
    const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (light + 0.05) / (dark + 0.05);
  };

  it("has 30 franchises that can be found by any common name", () => {
    expect(TEAMS).toHaveLength(30);
    expect(new Set(TEAMS.map((team) => team.slug)).size).toBe(30);
    for (const slug of ["lal", "LAL", "lakers", "los-angeles-lakers", "1610612747"]) {
      expect(teamFromSlug(slug)?.abbreviation).toBe("LAL");
    }
    expect(teamFromSlug("los-angeles-clippers")?.abbreviation).toBe("LAC");
    expect(teamFromSlug("trail-blazers")?.abbreviation).toBe("POR");
    expect(teamFromSlug("sonics")).toBeUndefined();
    expect(teamFromSlug("")).toBeUndefined();
  });

  it.each(TEAMS.map((team) => [team.abbreviation, team] as const))("%s colors stay legible in both themes", (_name, team) => {
    expect(contrast(team.band, "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(contrast(team.key.light, "#fffaf0")).toBeGreaterThanOrEqual(3);
    expect(contrast(team.key.dark, "#0d2147")).toBeGreaterThanOrEqual(3);
  });

  it("names teams the way they were known", () => {
    expect(teamNameFor(1610612744, "San Francisco", "Warriors")).toBe("Golden State Warriors");
    expect(teamNameFor(1610612760, "Seattle", "SuperSonics")).toBe("Seattle SuperSonics");
    expect(teamNameFor(1610612747, null, null)).toBe("Los Angeles Lakers");
    expect(isCurrentIdentity(1610612760, "SuperSonics")).toBe(false);
    expect(isCurrentIdentity(1610612760, "Thunder")).toBe(true);
  });

  it("tells a moved team from today's even when it kept its nickname", () => {
    expect(isCurrentIdentity(1610612751, "Nets", "NJN")).toBe(false);
    expect(isCurrentIdentity(1610612751, "Nets", "New Jersey")).toBe(false);
    expect(isCurrentIdentity(1610612763, "Grizzlies", "VAN")).toBe(false);
    expect(isCurrentIdentity(1610612751, "Nets", "BKN")).toBe(true);
    expect(isCurrentIdentity(1610612763, "Grizzlies", "Memphis")).toBe(true);
  });
});
