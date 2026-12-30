import { act, render } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import TypedHint from "@/components/home/TypedHint";

const HINTS = ["Who won last night?", "What is a pick and roll?", "Compare LeBron and Jordan"];
const shown = (container: HTMLElement) => container.querySelector("[data-hint]")!.textContent;
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("starts with a whole question, so the field is never empty before the page is live", () => {
  expect(renderToString(<TypedHint hints={HINTS} />)).toContain("Who won last night?");
});

it("erases a question and types the next, letter by letter, until every one has had its turn", async () => {
  const { container } = render(<TypedHint hints={HINTS} />);
  const seen = new Set<string>();
  let last = shown(container)!;
  for (let step = 0; step < 4_000; step += 1) {
    await wait(10);
    const text = shown(container)!;
    expect(Math.abs(text.length - last.length)).toBeLessThanOrEqual(1);
    expect(HINTS.some((hint) => hint.startsWith(text))).toBe(true);
    if (HINTS.includes(text)) seen.add(text);
    last = text;
  }
  expect([...seen].sort()).toEqual([...HINTS].sort());
});

it("keeps typing when the page around it is refreshed", async () => {
  const { container, rerender } = render(<TypedHint hints={HINTS} />);
  await wait(2_600);
  const halfway = shown(container)!;
  expect(halfway.length).toBeLessThan(HINTS[0].length);
  // The server sends the same examples again, in a new list.
  rerender(<TypedHint hints={[...HINTS]} />);
  await wait(100);
  expect(shown(container)!.length).toBeLessThan(halfway.length);
});

it("stands still for people who asked for less motion", async () => {
  vi.stubGlobal("matchMedia", (media: string) => ({ matches: media.includes("reduce"), media }));
  const { container } = render(<TypedHint hints={HINTS} />);
  await wait(60_000);
  expect(shown(container)).toBe("Who won last night?");
});

it("is decoration: the field has its own label", () => {
  const { container } = render(<TypedHint hints={HINTS} />);
  expect(container.firstElementChild).toHaveAttribute("aria-hidden", "true");
});
