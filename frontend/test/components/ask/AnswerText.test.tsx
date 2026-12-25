import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import AnswerText from "@/components/ask/AnswerText";

// Everything here goes through the real Markdown reader. What it makes a link of is the point.

const LEBRON = "/players/2544";
const STORY = "https://www.espn.com/nba/story/_/id/1/lakers";

const draw = (text: string, links: string[] = [LEBRON, STORY], isArriving = false) =>
  render(<AnswerText text={text} links={links} isArriving={isArriving} />).container;
const hrefs = (root: HTMLElement) => [...root.querySelectorAll("a")].map((link) => link.getAttribute("href"));

describe("links in an answer", () => {
  it("links the addresses the server announced, stories in a new tab", () => {
    draw(`[LeBron](${LEBRON}) in [a story](${STORY})`);
    expect(screen.getByRole("link", { name: "LeBron" })).toHaveAttribute("href", LEBRON);
    expect(screen.getByRole("link", { name: "LeBron" })).not.toHaveAttribute("target");
    const story = screen.getByRole("link", { name: "a story" });
    expect(story).toHaveAttribute("href", STORY);
    expect(story).toHaveAttribute("target", "_blank");
    expect(story).toHaveAttribute("rel", "noopener noreferrer");
  });

  it.each([
    ["a plain address", "https://evil.example/a"],
    ["an escaped slash", "https:\\//evil.example"],
    ["a character reference for the colon", "https&#58;//evil.example"],
    ["a character reference for a slash", "https:&#47;/evil.example"],
    ["an empty link inside the address", "https:[](x)//evil.example"],
    ["emphasis inside the address", "https:**//**evil.example"],
    ["a www address", "www.evil.example"],
    ["an email address", "someone@evil.example"],
    ["a written link", "[LeBron](https://evil.example)"],
    ["angle brackets", "<https://evil.example>"],
    ["a reference", "[LeBron][1]\n\n[1]: https://evil.example"],
    ["a reference that is its own text", "[LeBron]\n\n[LeBron]: https://evil.example"],
    ["a footnote", "LeBron[^1]\n\n[^1]: https://evil.example"],
    ["a script", "[LeBron](javascript:alert(1))"],
    ["a script with a reference", "[LeBron](java&#115;cript:alert(1))"],
    ["data", "[LeBron](data:text/html,hi)"],
    ["an address without a scheme", "[LeBron](//evil.example)"],
    ["a page of this site nobody announced", "[LeBron](/players/9)"],
    ["an announced page with more after it", `[LeBron](${LEBRON}/../../api/auth/signout)`],
    ["an announced page with a query", `[LeBron](${LEBRON}?next=//evil.example)`],
    ["an announced host with another path", "[LeBron](https://www.espn.com/other)"],
    ["an announced address as a user name", `[LeBron](https://www.espn.com@evil.example/nba/story/_/id/1/lakers)`],
  ])("never links %s", (_, text) => {
    const root = draw(text);
    expect(hrefs(root)).toEqual([]);
    expect(root.textContent!.trim()).not.toBe("");
  });

  it("will not link an unsafe address even when it was announced", () => {
    const bad = ["javascript:alert(1)", "//evil.example", "/\\evil.example", "/api/auth/signout", "https://a:b@evil.example/", "data:text/html,x"];
    expect(hrefs(draw(bad.map((href) => `[x](${href})`).join(" "), bad))).toEqual([]);
  });

  it("recognises an announced address that Markdown writes another way", () => {
    const links = ["https://www.espn.com/story?a=1&b=Dončić%20x", "https://www.nba.com/a_b_c"];
    expect(hrefs(draw(`[one](${links[0]}) [two](${links[1]})`, links))).toEqual(links);
  });
});

describe("what never renders", () => {
  it.each([
    ["a picture", "Before ![pic](https://evil.example/p.png) after"],
    ["a picture in a link", `Before [![pic](https://evil.example/p.png)](${LEBRON}) after`],
    ["HTML", 'Before <img src=x onerror="alert(1)"> <script>alert(1)</script> after'],
    ["a block of HTML", 'Before\n\n<iframe src="https://evil.example"></iframe>\n\n<div style="position:fixed">x</div>\n\nafter'],
    ["a form", '- [ ] Before\n- [x] after\n\n<form action="https://evil.example"><input name="q"></form>'],
  ])("%s", (_, text) => {
    const root = draw(text);
    expect(root.querySelector("img, script, iframe, form, input, style, svg, object, video, [style], [onerror]")).toBeNull();
    expect(root.textContent).toMatch(/Before[\s\S]*after/);
  });

  it("a heading, because the page has its own", () => {
    const root = draw("# Big\n\ntext\n\n### Small");
    expect(root.querySelector("h1, h2, h3, h4, h5, h6")).toBeNull();
    expect(root).toHaveTextContent("Big");
  });
});

describe("tables", () => {
  const TABLE = "| Player | Team | PTS | FG% |\n| --- | --- | --- | --- |\n| [LeBron](/players/2544) | LAL | 30.4 | 51.2% |\n| Luka | LAL | 28.1 | – |";

  it("line words up on the left and figures on the right", () => {
    draw(TABLE);
    const isLeft = (name: string, role = "cell") => screen.getAllByRole(role, { name })[0].classList.contains("left");
    expect(["Player", "Team", "PTS", "FG%"].map((name) => isLeft(name, "columnheader"))).toEqual([true, true, false, false]);
    expect([isLeft("LeBron"), isLeft("30.4"), isLeft("–")]).toEqual([true, false, false]);
  });

  it("can be scrolled with the keyboard", () => {
    draw(TABLE);
    expect(screen.getByRole("region", { name: "Table in the answer" })).toHaveAttribute("tabindex", "0");
  });
});

it("draws an answer that is still arriving without loose marks", () => {
  expect(draw("LeBron has **30", [], true)).toHaveTextContent(/^LeBron has 30$/);
  expect(draw("Here:\n\n| Player | PTS |", [], true)).toHaveTextContent(/^Here:$/);
});
