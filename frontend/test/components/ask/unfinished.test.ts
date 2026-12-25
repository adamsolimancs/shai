import { describe, expect, it } from "vitest";

import { settle } from "@/components/ask/unfinished";

describe("settle", () => {
  it.each([
    ["plain text", "LeBron has 30", "LeBron has 30"],
    ["finished bold", "**LeBron** has", "**LeBron** has"],
    ["finished bold at the end", "**LeBron**", "**LeBron**"],
    ["open bold", "**LeBron Ja", "**LeBron Ja**"],
    ["bold that has only begun", "He is **", "He is "],
    ["bold half closed", "**LeBron*", "**LeBron**"],
    ["open italics", "He is *great", "He is *great*"],
    ["italics in bold", "**all *three", "**all *three***"],
    ["a space before the mark that is missing", "**LeBron ", "**LeBron**"],
    ["open code", "`fg", "`fg`"],
    ["a star that is a times sign", "3 * 4 is 12", "3 * 4 is 12"],
    ["a star that is a bullet", "* LeBron", "* LeBron"],
    ["a star in an address", "[x](https://a.example/*b) and", "[x](https://a.example/*b) and"],
    ["an escaped star", "5\\* hotel", "5\\* hotel"],
    ["a bullet with nothing in it", "One\n-", "One"],
    ["a line that would make a heading of the one above", "One\n--", "One"],
    ["the start of a heading", "One\n##", "One"],
    ["the start of a numbered list", "One\n2.", "One"],
    ["a figure at the start of a line", "One\n\n30", "One\n\n30"],
    ["the first line of a table", "One\n\n| A | B |\n", "One\n"],
    ["a table with half a second line", "One\n\n| A | B |\n| --", "One\n"],
    ["a table without rows", "| A | B |\n| --- | --- |\n", "| A | B |\n| --- | --- |"],
    ["half a row", "| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3", "| A | B |\n| --- | --- |\n| 1 | 2 |"],
    ["nothing", "", ""],
  ])("%s", (_, text, settled) => {
    expect(settle(text)).toBe(settled);
  });

  it("only ever holds back the end, whatever has arrived", () => {
    const answer = "**LeBron James** has *30.4* points.\n\n| Player | PTS |\n| --- | --- |\n| **LeBron** | 30 |\n\n- One **two**\n- `three` four\n\n1. Five";
    for (let end = 0; end <= answer.length; end += 1) {
      const drawn = settle(answer.slice(0, end)).replace(/[*`]+$/, "").trimEnd();
      expect(answer.startsWith(drawn)).toBe(true);
    }
  });
});
