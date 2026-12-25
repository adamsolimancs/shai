import { describe, expect, it } from "vitest";

import { LinkBook, LinkFilter, webAddress } from "@/lib/assistant/links";

const STORY = "https://www.espn.com/nba/story/_/id/1/lakers-win";

function book() {
  const links = new LinkBook();
  links.add({ type: "player", href: "/players/2544", playerId: 2544, name: "LeBron James" });
  links.add({ type: "team", href: "/teams/los-angeles-lakers", teamId: 1610612747, name: "Los Angeles Lakers" });
  links.add({ type: "story", href: STORY, title: "Lakers win", source: "ESPN", publishedAt: null, imageUrl: null });
  links.addWithoutCard("/boxscore/0022600001");
  return links;
}

function run(input: string, size = input.length || 1) {
  const filter = new LinkFilter(book());
  let output = "";
  for (let i = 0; i < input.length; i += size) output += filter.push(input.slice(i, i + size));
  return { output: output + filter.flush(), cards: filter.cards().map((card) => card.href) };
}

const CASES: [string, string, string][] = [
  ["a known path", "Ask [LeBron James](/players/2544) now", "Ask [LeBron James](/players/2544) now"],
  ["a known story", `Read [this](${STORY}).`, `Read [this](${STORY}).`],
  ["an address without a card", "[Box score](/boxscore/0022600001)", "[Box score](/boxscore/0022600001)"],
  ["a title on a known link", '[LeBron](/players/2544 "King") won', "[LeBron](/players/2544) won"],
  ["an unknown path", "[Jordan](/players/893) was great", "Jordan was great"],
  ["a known path with extras", "[LeBron](/players/2544?x=1)", "LeBron"],
  ["another site", "[Click](https://evil.example/a?b=c) here", "Click here"],
  ["a script address", "[Click](javascript:alert(1)) here", "Click here"],
  ["brackets inside the label", "[a [b] c](https://evil.example)", "a \\[b\\] c"],
  ["emphasis around a link", "**[Jordan](/players/893)**: 30.1", "**Jordan**: 30.1"],
  ["an image", "![pic](https://evil.example/p.png) ok", "pic ok"],
  ["an image in a link", "[![pic](https://evil.example/p.png)](/players/2544)", "[pic](/players/2544)"],
  ["a reference link", "[Jordan][1] won\n\n[1]: https://evil.example/a", "Jordan won\n\n1: evil.example"],
  ["a bare address", "See https://www.evil.example/path?q=1, or not", "See evil.example, or not"],
  ["a bare www address", "See www.evil.example/path.", "See evil.example."],
  ["a bare known address", `See ${STORY}.`, `See ${STORY}.`],
  ["an angled address", "See <https://evil.example/a> now", "See evil.example now"],
  ["an HTML link", 'See <a href="https://evil.example">this</a> now', "See  this  now"],
  ["an escaped bracket", "\\[a](https://evil.example)", "\\[a](evil.example)"],
  ["ordinary brackets", "He shot 50% [in wins] and won", "He shot 50% \\[in wins\\] and won"],
  ["comparisons and exclamations", "Under 5 < 6 and <10! Wow! http", "Under 5 \\< 6 and \\<10! Wow! http"],
  ["a table", "| [LeBron](/players/2544) | 25.1 |\n| --- | --- |\n| [X](/players/9) | 1 |", "| [LeBron](/players/2544) | 25.1 |\n| --- | --- |\n| X | 1 |"],
  ["a link that never ends", "See [Jordan](https://evil.exam", "See Jordan"],
  ["a label that never ends", "See [Jordan", "See \\[Jordan"],
  // Taking a piece out must not join what is on either side of it into a link, image or tag.
  ["a tag inside a link", "[x]<b>(//evil.example)", "\\[x\\] (//evil.example)"],
  ["a tag inside a script link", "[x]<b>(javascript:alert(1))", "\\[x\\] (javascript:alert(1))"],
  ["tags inside an image", "!<i>[p]<b>(//evil.example/p.png)", "! \\[p\\] (//evil.example/p.png)"],
  ["a tag inside a tag", "<<b>img src=x>", "\\< img src=x>"],
  ["a bracket inside a tag", "< [b>", "\\< \\[b>"],
  ["a tag inside an address", "https:<b>//evil.example", "https: //evil.example"],
  ["a tag that never ends inside an address", "https:<//evil.example", "https:\\<//evil.example"],
  ["words that start like an address", "He hit the hoop with wwow", "He hit the hoop with wwow"],
];

describe("LinkFilter", () => {
  it.each(CASES)("handles %s, however the stream is cut", (_, input, expected) => {
    for (let size = 1; size <= input.length; size += 1) expect(run(input, size).output).toBe(expected);
  });

  it("never lets an unknown address through as a link at any cut", () => {
    const input = CASES.map(([, value]) => value).join("\n\n");
    for (let size = 1; size < 40; size += 1) {
      const { output } = run(input, size);
      expect(output).not.toMatch(/\]\((?!\/players\/2544\)|\/boxscore\/0022600001\)|https:\/\/www\.espn\.com|evil\.example\))/);
      expect(output).not.toMatch(/https?:\/\/(?!www\.espn\.com)|www\.evil/);
    }
  });

  it("sends plain text on at once and holds only what could be a link", () => {
    const filter = new LinkFilter(book());
    expect(filter.push("The Lakers won. ")).toBe("The Lakers won. ");
    expect(filter.push("[LeBron](/play")).toBe("");
    expect(filter.push("ers/2544) had 30")).toBe("[LeBron](/players/2544) had 30");
  });

  it("does not hold text forever for a bracket that never closes", () => {
    const filter = new LinkFilter(book());
    expect(filter.push(`[${"a ".repeat(400)}`).length).toBeGreaterThan(700);
  });

  it("approves each kept address once, before its text", () => {
    const heard: string[] = [];
    const filter = new LinkFilter(book(), (href) => heard.push(href));
    filter.push("[LeBron](/players/25");
    expect(heard).toEqual([]);
    filter.push("44) and [LeBron](/players/2544), not [X](/players/9). [Box](/boxscore/0022600001)");
    expect(heard).toEqual(["/players/2544", "/boxscore/0022600001"]);
  });

  it("lists cards for kept links only, once each, in the order they appear", () => {
    const { cards } = run(`[Lakers](/teams/los-angeles-lakers) [X](/players/9) [LeBron](/players/2544) [Lakers](/teams/los-angeles-lakers) [box](/boxscore/0022600001) ${STORY}`);
    expect(cards).toEqual(["/teams/los-angeles-lakers", "/players/2544", STORY]);
  });
});

describe("LinkBook", () => {
  it("keeps the more detailed of two cards for one address", () => {
    const links = new LinkBook();
    const card = { type: "team", href: "/teams/x", teamId: 1, name: "X" } as const;
    links.add({ ...card, detail: "20-5" });
    links.add(card);
    expect(links.get("/teams/x")).toHaveProperty("detail", "20-5");
  });
});

describe("webAddress", () => {
  it.each([
    ["https://a.example/b_(c)|d", "https://a.example/b_%28c%29%7Cd"],
    ["javascript:alert(1)", null], ["ftp://a.example", null], ["https://user:pass@a.example", null], ["nope", null],
  ])("%s", (input, expected) => expect(webAddress(input)).toBe(expected));
});
