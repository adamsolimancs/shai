import { describe, expect, it } from "vitest";

import { isGameDate, isGameId, isNameSlug, isSupportedSeason, parsePlayerId } from "@/lib/validate";

const CURRENT = "2026-27";

describe("what a visitor may ask for", () => {
  it.each([["2", 2], ["2544", 2544], ["2500000", 2_500_000], ["600000015", 600_000_015]])(
    "reads the player id %s", (value, id) => expect(parsePlayerId(value)).toBe(id));

  it.each(["", "0", "007", "-5", "2544.0", "1e3", " 2544", "2500001", "599999999", "600100000", "99999999999", "2544;drop"])(
    "refuses the player id %j", (value) => expect(parsePlayerId(value)).toBeNull());

  it.each([
    ["0029600001", true], // The first season with box scores.
    ["0029500001", false],
    ["0049900401", true], // The two digits turn over in 1999-2000.
    ["0020000001", true],
    ["0022600422", true],
    ["0022700001", false], // Next season.
    ["0072600001", false],
    ["002260042", false],
    ["00226004222", false],
    ["0022600abc", false],
  ])("game id %s: %s", (value, expected) => expect(isGameId(value, CURRENT)).toBe(expected));

  it.each([
    ["1996-11-01", true],
    ["1996-10-01", true],
    ["1996-09-30", false],
    ["2020-10-11", true], // The bubble Finals.
    ["2027-06-20", true],
    ["2027-10-01", false],
    ["2026-02-30", false],
    ["yesterday", false],
    [undefined, false],
    [["2026-12-24"], false],
  ])("day %j: %s", (value, expected) => expect(isGameDate(value, CURRENT)).toBe(expected));

  it.each([["1995-96", false], ["1996-97", true], ["2026-27", true], ["2027-28", false], ["2025-27", false], ["2025", false]])(
    "season %s: %s", (value, expected) => expect(isSupportedSeason(value, CURRENT)).toBe(expected));

  it.each([
    ["lebron-james", true],
    ["nene", true],
    ["og-anunoby", true],
    ["x", false],
    ["1-2-3", false],
    ["-lebron", false],
    ["lebron--james", false],
    ["LeBron", false],
    ["../info", false],
    ["a".repeat(60), true],
    ["a".repeat(61), false],
  ])("name %s: %s", (value, expected) => expect(isNameSlug(value)).toBe(expected));
});
