import { describe, expect, it } from "vitest";

import { askHref, choose, completeName, namesToShow, readSearch, type Choice } from "@/lib/searchIntent";
import type { NameMatch } from "@/lib/types";

import found from "./searchMatches.json";

const NOW = new Date("2026-12-25T17:00:00Z"); // A Friday, at noon in New York.

// What the real backend answered for each of these names, trimmed to six rows.
const MATCHES = found as unknown as Record<string, NameMatch[]>;

function matchesFor(name: string): NameMatch[] {
  if (name.length < 2) return []; // Too short to look up.
  if (!(name in MATCHES)) throw new Error(`No saved answer for "${name}"`);
  return MATCHES[name];
}

function goesTo(choice: Choice): string | null {
  if (choice.kind === "name" || choice.kind === "lookup") return choice.href;
  return choice.kind === "place" ? choice.place.href : choice.kind === "ask" ? "ask" : choice.kind === "wait" ? "wait" : null;
}
const enter = (text: string) => {
  const reading = readSearch(text, NOW);
  return goesTo(choose(reading, matchesFor(reading.name)));
};

const NAMES: [string, string][] = [
  // Full names, parts of names and accents
  ["LeBron James", "/players/2544"],
  ["lebron", "/players/2544"],
  ["lebr", "/players/2544"],
  ["curry", "/players/201939"],
  ["jordan", "/players/893"],
  ["Luka Dončić", "/players/1629029"],
  ["doncic", "/players/1629029"],
  ["jokić", "/players/203999"],
  ["kareem abdul jabbar", "/players/76003"],
  ["shaquille oneal", "/players/406"],
  // Names that look like something else
  ["Will Barton", "/players/203115"],
  ["Isaiah Thomas", "/players/202738"],
  ["Isiah Thomas", "/players/78318"],
  ["Dejounte Murray", "/players/1627749"],
  ["Grant Hill", "/players/255"],
  ["Travis Best", "/players/696"],
  ["World Free", "/players/76753"],
  ["Jerry West", "/players/78497"],
  ["Magic Johnson", "/players/77142"],
  // Nicknames
  ["the answer", "/players/947"],
  ["king james", "/players/2544"],
  ["wemby", "/players/1641705"],
  ["sga", "/players/1628983"],
  ["kd", "/players/201142"],
  ["game 6 klay", "/players/202691"],
  ["the truth", "/players/1718"],
  // Misspellings of the whole name
  ["lebrn james", "/players/2544"],
  ["lebron jmaes", "/players/2544"],
  ["stephen currry", "/players/201939"],
  ["jason tatum", "/players/1628369"],
  ["tatum jayson", "/players/1628369"],
  ["giannis antetokumpo", "/players/203507"],
  // Teams
  ["Magic", "/teams/orlando-magic"],
  ["Heat", "/teams/miami-heat"],
  ["the heat", "/teams/miami-heat"],
  ["lakers", "/teams/los-angeles-lakers"],
  ["LAL", "/teams/los-angeles-lakers"],
  ["boston", "/teams/boston-celtics"],
  ["golden state warriors", "/teams/golden-state-warriors"],
  ["76ers", "/teams/philadelphia-76ers"],
  ["sixers", "/teams/philadelphia-76ers"],
  ["dubs", "/teams/golden-state-warriors"],
];

const PAGES: [string, string][] = [
  ["lebron stats", "/players/2544"],
  ["LeBron's stats", "/players/2544"],
  ["stats for lebron", "/players/2544"],
  ["show me lebron stats", "/players/2544"],
  ["lebron stats this season", "/players/2544"],
  ["will barton stats", "/players/203115"],
  ["curry profile", "/players/201939"],
  ["wemby stats", "/players/1641705"],
  ["the answer stats", "/players/947"],
  ["michael jordan career stats", "/players/893"],
  ["lebron james game log", "/players/2544#game-log"],
  ["luka games", "/players/1629029#game-log"],
  ["lakers roster", "/teams/los-angeles-lakers"],
  ["the lakers roster", "/teams/los-angeles-lakers"],
  ["roster of the lakers", "/teams/los-angeles-lakers"],
  ["celtics schedule", "/teams/boston-celtics"],
  ["knicks games", "/teams/new-york-knicks"],
  ["knicks game", "/teams/new-york-knicks"],
  ["knicks next game", "/teams/new-york-knicks"],
  ["sixers schedule", "/teams/philadelphia-76ers"],
  ["go to the bulls page", "/teams/chicago-bulls"],
  ["knicks news", "/news?team=new-york-knicks"],
  ["news about the lakers", "/news?team=los-angeles-lakers"],
  ["celtics standings", "/teams"],
];

const PLACES: [string, string][] = [
  ["scores", "/scores"],
  ["NBA scores", "/scores"],
  ["show me the scores", "/scores"],
  ["schedule", "/scores"],
  ["scores yesterday", "/scores?date=2026-12-24"],
  ["christmas games", "/scores?date=2026-12-25"],
  ["christmas day scores", "/scores?date=2026-12-25"],
  ["christmas games 2024", "/scores?date=2024-12-25"],
  ["yesterday's scores", "/scores?date=2026-12-24"],
  ["scores last night", "/scores?date=2026-12-24"],
  ["games tonight", "/scores?date=2026-12-25"],
  ["games tomorrow", "/scores?date=2026-12-26"],
  ["scores dec 23", "/scores?date=2026-12-23"],
  ["scores for December 23rd", "/scores?date=2026-12-23"],
  ["scores 12/23", "/scores?date=2026-12-23"],
  ["scores 12/23/2024", "/scores?date=2024-12-23"],
  ["scores 2024-12-23", "/scores?date=2024-12-23"],
  ["june 11 1997 scores", "/scores?date=1997-06-11"],
  ["scores dec 28", "/scores?date=2025-12-28"],
  ["schedule jan 5", "/scores?date=2027-01-05"],
  ["scores tuesday", "/scores?date=2026-12-22"],
  ["schedule tuesday", "/scores?date=2026-12-29"],
  ["scores last friday", "/scores?date=2026-12-18"],
  ["standings", "/teams"],
  ["teams", "/teams"],
  ["leaders", "/players"],
  ["league leaders", "/players"],
  ["blocks leaders", "/players?stat=BLK"],
  ["scoring leaders", "/players?stat=PTS"],
  ["news", "/news"],
  ["latest news", "/news"],
  ["videos", "/videos"],
  ["highlights", "/videos"],
];

const QUESTIONS = [
  "lebron vs jordan",
  "lebron or jordan",
  "who leads the league in blocks",
  "what is a double double",
  "what's a pick and roll",
  "luka last 5 games",
  "best defense",
  "who is lebron",
  "is wemby good",
  "will the lakers win",
  "will lebron play",
  "can bartemur",
  "how tall is wemby",
  "lebron?",
  "Jokić stats vs Embiid stats",
  "lebron points",
  "lebron stats 2016",
  "lebron and wade",
  "tatum injury",
  "lebron news",
  "news about basketball",
  "lakers last game",
  "bulls 1996",
  "best stats",
  "all stats",
  "points per game",
  "mvp",
  "trade",
  "dunk",
  "game 6",
  "pick and roll",
  "scores dec 45",
  "scores 1950-01-01",
  "caitlin clark",
  "curry roster",
  "lakers game log",
  "seattle",
  "quien es lebron",
  "レブロン",
  "Explain the salary cap",
];

describe("what Enter does", () => {
  it.each([...NAMES, ...PAGES, ...PLACES])("%j opens %s", (text, href) => expect(enter(text)).toBe(href));
  it.each(QUESTIONS)("%j is a question", (text) => expect(enter(text)).toBe("ask"));
  it.each(["", "  ", "?!", "…"])("%j does nothing", (text) => expect(enter(text)).toBeNull());

  it("opens a name that begins like a question once there is such a player", () => {
    const player: NameMatch = { type: "player", id: 7, name: "Can Bartemur", subtitle: null, url: "/players/7", match: "exact" };
    expect(goesTo(choose(readSearch("can bartemur"), [player]))).toBe("/players/7");
  });

  it("waits only for text that could be a name", () => {
    const early = (text: string) => goesTo(choose(readSearch(text, NOW), "loading"));
    expect(["lebron", "will barton", "lebron stats", "best"].map(early)).toEqual(["wait", "wait", "wait", "wait"]);
    expect(["who leads the league in blocks", "lebron vs jordan", "best defense", "will the lakers win"].map(early)).toEqual(["ask", "ask", "ask", "ask"]);
    expect(["lakers", "lakers roster", "scores"].map(early)).toEqual(["/teams/los-angeles-lakers", "/teams/los-angeles-lakers", "/scores"]);
  });

  it("lets the player page try a name while names cannot be looked up", () => {
    const failed = (text: string) => goesTo(choose(readSearch(text, NOW), "failed"));
    expect(failed("  Luka Dončić ")).toBe("/players/luka-doncic");
    expect(failed("Lakers")).toBe("/teams/los-angeles-lakers");
    expect(failed("trade")).toBe("ask");
    expect(failed("the quick brown fox")).toBe("ask");
  });

  it("never opens a page for a fuzzy match alone", () => {
    const fuzzy: NameMatch = { type: "player", id: 1, name: "Jayson Tatum", subtitle: "BOS", url: "/players/1", match: "fuzzy" };
    for (const text of ["tatum good", "is tatum", "big tatum", "jayson tatum injury", "tatums best"]) {
      expect(goesTo(choose(readSearch(text), [fuzzy])), text).toBe("ask");
    }
  });
});

describe("the names under the box", () => {
  it("leaves out guesses that have nothing in common with the text", () => {
    const shown = (text: string) => namesToShow(readSearch(text, NOW), matchesFor(readSearch(text, NOW).name)).map(({ name }) => name);
    expect(shown("seattle")).toEqual([]);
    expect(shown("trade")).toEqual([]);
    expect(shown("who is lebron")).toEqual(["LeBron James"]);
    expect(shown("curry")).toContain("Dell Curry");
  });
});

describe("completeName", () => {
  it.each([
    ["lebr", "LeBron James", "on James", "LeBron James"],
    ["lebron ", "LeBron James", "James", "LeBron James"],
    ["LEBRON J", "LeBron James", "ames", "LeBron James"],
    ["curr", "Stephen Curry", "y", "Curry"],
    ["lake", "Los Angeles Lakers", "rs", "Lakers"],
    ["luka don", "Luka Dončić", "čić", "Luka Dončić"],
    ["luka donc", "Luka Dončić", "ić", "Luka Dončić"],
    ["đuri", "Nikola Đurišić", "šić", "Đurišić"],
    ["durisi", "Nikola Đurišić", "ć", "Đurišić"],
    ["shai gilgeous a", "Shai Gilgeous-Alexander", "lexander", "Shai Gilgeous-Alexander"],
    ["alex", "Shai Gilgeous-Alexander", "ander", "Alexander"],
    ["deaaron", "De'Aaron Fox", " Fox", "De'Aaron Fox"],
    ["de'aa", "De'Aaron Fox", "ron Fox", "De'Aaron Fox"],
    ["jj red", "J.J. Redick", "ick", "J.J. Redick"],
  ])("%j in %s offers %j", (typed, name, rest, value) => expect(completeName(typed, name)).toEqual({ rest, value }));

  it.each([["ebron", "LeBron James"], ["LeBron James", "LeBron James"], ["lebron  j", "LeBron James"], ["", "LeBron James"], ["bron", "LeBron James"]])(
    "%j in %s offers nothing",
    (typed, name) => expect(completeName(typed, name)).toBeNull(),
  );
});

it("puts any question safely in an address", () => {
  expect(askHref("Who has 30 & 10?")).toBe("/ask?q=Who+has+30+%26+10%3F");
});

describe("a day by its nearness", () => {
  const at = (text: string, now: string, timeZone: string) => goesTo(choose(readSearch(text, new Date(now), timeZone), []));

  it("tonight is still the night that is ending, past midnight", () => {
    // The page is called "Tonight's scores" at that hour too.
    expect(at("tonight's scores", "2026-12-26T05:10:00Z", "America/New_York")).toBe("/scores?date=2026-12-25");
    expect(at("tonight's scores", "2026-12-26T12:00:00Z", "America/New_York")).toBe("/scores?date=2026-12-26");
    expect(at("last night's scores", "2026-12-26T05:10:00Z", "America/New_York")).toBe("/scores?date=2026-12-25");
  });

  it("today is the visitor's own", () => {
    // Ten past midnight on the 26th in New York.
    expect(at("today's scores", "2026-12-26T05:10:00Z", "America/Los_Angeles")).toBe("/scores?date=2026-12-25");
    expect(at("today's scores", "2026-12-26T05:10:00Z", "America/New_York")).toBe("/scores?date=2026-12-26");
  });
});
