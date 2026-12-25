import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import ErrorPage from "@/app/error";

it("a page that breaks says so in plain words, logs the reason and can be tried again", () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const reset = vi.fn();
  const error = new Error("Cannot read properties of undefined");
  render(<ErrorPage error={error} reset={reset} />);
  expect(screen.getByRole("alert")).toHaveTextContent("This page didn’t load");
  expect(screen.getByRole("alert")).not.toHaveTextContent("undefined");
  expect(log).toHaveBeenCalledWith(error);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(reset).toHaveBeenCalledOnce();
  log.mockRestore();
});
