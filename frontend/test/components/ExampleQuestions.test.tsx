import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";

import ExampleQuestions from "@/components/home/ExampleQuestions";

it("links each question to its answer, and shows nothing without questions", () => {
  const { container, rerender } = render(<ExampleQuestions questions={[]} />);
  expect(container).toBeEmptyDOMElement();
  rerender(<ExampleQuestions questions={["Who has the most points & rebounds?"]} />);
  expect(screen.getByRole("link", { name: "Who has the most points & rebounds?" })).toHaveAttribute(
    "href",
    "/ask?q=Who+has+the+most+points+%26+rebounds%3F",
  );
});
