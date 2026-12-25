import { describe, expect, it } from "vitest";

import { mentionsPlayer, teamsIn } from "@/lib/mentions";
import { teamsInNews } from "@/lib/news";

const teams = (...texts: string[]) => teamsIn(...texts).map((team) => team.abbreviation).sort().join(" ");

describe("teams a headline is about", () => {
  // Most of these are headlines and video titles the real feeds carried in December 2026.
  it.each([
    ["Knicks lock up All-Star center Towns with four-year, $220 million extension", "NYK"],
    ["Lakers' Doncic out with quad injury for Christmas Day clash with LeBron, 76ers", "LAL PHI"],
    ["Wolves' star guard Edwards (knee) targeting mid-to-late January return", "MIN"],
    ["Spurs/Cavs Breakdown & All-Star Voting is OPEN!", "CLE SAS"],
    ["Maxey Leads Sixers with 31 in Win Over Mavs!", "DAL PHI"],
    ["EXTENDED: TRAIL BLAZERS at CELTICS | FULL GAME HIGHLIGHTS", "BOS POR"],
    ["ROCKETS at 76ERS | FULL GAME HIGHLIGHTS", "HOU PHI"],
    ["starting with Spurs-Knicks and ending with Nuggets-Warriors", "DEN GSW NYK SAS"],
    ["Detroit Pistons vs. OKC Thunder", "DET OKC"],
    ["The LA Clippers created over 5,000 holiday stockings", "LAC"],
    ["Adam Silver explains why the NBA approved Vegas' expansion before Seattle", ""],
  ])("%s", (title, expected) => expect(teams(title)).toBe(expected));

  it.each([
    ["Miami Heat sign a guard", "MIA"],
    ["the miami heat are here", "MIA"],
    ["Heat guard Mitchell out two weeks", "MIA"],
    ["Heat’s Adebayo listed as questionable for Friday", "MIA"],
    ["Why the Heat are rolling again after a slow start", "MIA"],
    ["Bulls rout the Heat, who have now lost three straight games", "CHI MIA"],
    ["HEAT at CELTICS | FULL GAME HIGHLIGHTS", "BOS MIA"],
    ["Heat vs. Magic", "MIA ORL"],
    ["Knicks beat Jazz", "NYK UTA"],
    ["Jazz-Knicks: Three Things We Learned", "NYK UTA"],
    ["Banchero and the Magic finally look healthy this winter", "ORL"],
    ["Orlando Gets Its Magic Back", "ORL"],
  ])("knows Heat, Magic and Jazz as teams: %s", (title, expected) => expect(teams(title)).toBe(expected));

  it.each([
    "Turning Up the Heat on Christmas Day",
    "Edwards feels the heat after another loss",
    "Heat check: Curry hits nine threes",
    "Nobody passes like Magic Johnson did for so many years",
    "LeBron joins Magic Johnson in the record book",
    "Christmas Magic at the Garden",
    "Magic in the air as the season opens",
    "HEAT CHECK! Best Threes of the Week",
    "Wembanyama loves jazz and chess",
    "All That Jazz: A Night in New Orleans",
    "He nets 40 and spurs a comeback that bucks the trend",
    "Hornets fall again",
  ])("does not take a word for a team: %s", (title) => expect(teams(title)).toBe(title.startsWith("Hornets") ? "CHA" : ""));

  it("reads the summary on its own terms", () => {
    expect(teams("A Star Returns to Practice", "Adebayo went through a full practice with the Heat on Friday.")).toBe("MIA");
    const story = { id: "1", source: "ESPN", url: "https://example.com", title: "Trade talk", summary: "The Suns and Hawks have spoken." };
    expect(teamsInNews([story]).map((team) => team.abbreviation)).toEqual(["ATL", "PHX"]);
  });
});

describe("players a headline names", () => {
  it.each([
    ["Luka Dončić", "Lakers star Luka Doncic will sit out", true],
    ["Luka Doncic", "Luka Dončić and Austin Reaves", true],
    ["LeBron James", "LeBron James' return", true],
    ["LeBron James", "LeBron returns", false],
    ["LeBron James", "LeBron Jameson signs", false],
    ["Shai Gilgeous-Alexander", "SHAI GILGEOUS-ALEXANDER GOES OFF", true],
    ["PJ Washington", "P.J. Washington is back", true],
    ["P.J. Washington", "PJ Washington is back", true],
    ["Gary Trent Jr.", "Days after Gary Trent Jr. salary cap punishment", true],
    ["Gary Trent", "Days after Gary Trent Jr. salary cap punishment", false],
    ["Gary Payton", "Gary Payton II starts", false],
    ["Gary Payton II", "Gary Payton II starts", true],
    ["Jimmy Butler III", "Jimmy Butler scores 30", true],
    ["Jimmy Butler III", "Jimmy Butler III scores 30", true],
    ["", "Anything", false],
  ])("%s in “%s”: %s", (name, text, expected) => expect(mentionsPlayer(name, null, text)).toBe(expected));
});
