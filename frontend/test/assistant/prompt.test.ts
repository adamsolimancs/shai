import { expect, it } from "vitest";

import { todayNote } from "@/lib/assistant/prompt";

it("gives the time as well as the date, in New York", () => {
  expect(todayNote(new Date("2026-12-26T00:05:00Z"))).toBe(
    "Today is Friday, December 25, 2026 (2026-12-25), and it is 7:05 PM in US Eastern time. The current NBA season is 2026-27, and the last one was 2025-26.",
  );
});

it("says which games tonight's are while the night is not over", () => {
  expect(todayNote(new Date("2026-12-26T05:10:00Z"))).toContain('Today is Saturday, December 26, 2026 (2026-12-26), and it is 12:10 AM in US Eastern time. Last night is not over yet, so "tonight" can also mean the games of 2026-12-25.');
  expect(todayNote(new Date("2026-12-26T10:00:00Z"))).not.toContain("tonight");
});
