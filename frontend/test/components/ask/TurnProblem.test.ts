import { expect, it } from "vitest";

import { waitText } from "@/components/ask/TurnProblem";

const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();

it.each([
  ["a second", at(25, 12), 1_000, "You can ask again in 1 second."],
  ["part of a second", at(25, 12), 1_200, "You can ask again in 2 seconds."],
  ["under a minute", at(25, 12), 45_000, "You can ask again in 45 seconds."],
  ["later today", at(25, 21), 3 * 3_600_000, "You can ask again at 9:00 PM."],
  ["midnight", at(26, 0), 2 * 3_600_000, "You can ask again tomorrow at 12:00 AM."],
])("says when %s is left", (_, retryAt, wait, text) => {
  // Newer browsers put a narrow space before PM.
  expect(waitText(wait, retryAt).replace(/\s/g, " ")).toBe(text);
});
