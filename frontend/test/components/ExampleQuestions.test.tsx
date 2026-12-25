import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";

import ExampleQuestions, { QUESTIONS } from "@/components/home/ExampleQuestions";
import { choose, readSearch } from "@/lib/searchIntent";

it("links each question to its answer", () => {
  render(<ExampleQuestions />);
  const links = screen.getAllByRole("link");
  expect(links.map((link) => link.textContent)).toEqual([...QUESTIONS]);
  for (const link of links) expect(new URL(link.getAttribute("href")!, "https://shai.example").searchParams.get("q")).toBe(link.textContent);
});

it("only shows questions the search box would also send to an answer", () => {
  for (const question of QUESTIONS) expect(choose(readSearch(question, "2026-12-25"), []).kind).toBe("ask");
});
