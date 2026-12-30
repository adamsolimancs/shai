import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";

import ExampleQuestions, { QUESTIONS } from "@/components/home/ExampleQuestions";
import { NAME_HINTS, QUESTION_HINTS } from "@/components/home/hints";
import { choose, readSearch } from "@/lib/searchIntent";

it("links each question to its answer", () => {
  render(<ExampleQuestions />);
  const links = screen.getAllByRole("link");
  expect(links.map((link) => link.textContent)).toEqual([...QUESTIONS]);
  for (const link of links) expect(new URL(link.getAttribute("href")!, "https://shai.example").searchParams.get("q")).toBe(link.textContent);
});

it("only shows questions the search box would also send to an answer", () => {
  for (const question of [...QUESTIONS, ...QUESTION_HINTS]) expect([question, choose(readSearch(question, new Date("2026-12-25T17:00:00Z")), []).kind]).toEqual([question, "ask"]);
});

it("types something other than what the buttons already say, short enough for a phone", () => {
  for (const hint of [...QUESTION_HINTS, ...NAME_HINTS]) {
    expect(QUESTIONS).not.toContain(hint);
    expect(hint.length, hint).toBeLessThanOrEqual(34);
  }
});
