import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import ThemeToggle from "@/components/ThemeToggle";

const CONSENT = "shai-theme-consent";
const page = document.documentElement;
const prefersDark = (matches: boolean) => vi.spyOn(window, "matchMedia").mockReturnValue({ matches } as MediaQueryList);
// The button settles just after the page has loaded.
const show = async () => {
  render(<ThemeToggle />);
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
};
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  window.localStorage.clear();
  document.cookie = "shai-color-mode=; Max-Age=0; Path=/";
  page.className = "";
});
afterEach(() => vi.restoreAllMocks());

describe("ThemeToggle", () => {
  it("starts from the saved choice, over what the system prefers, and saves the next one", async () => {
    window.localStorage.setItem(CONSENT, "granted");
    document.cookie = "shai-color-mode=dark; Path=/";
    prefersDark(false);
    await show();
    expect(page.dataset.theme).toBe("dark");
    press("Switch to light mode");
    expect(page.dataset.theme).toBe("light");
    expect(page).not.toHaveClass("dark");
    expect(document.cookie).toContain("shai-color-mode=light");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("follows the system until a choice is saved", async () => {
    // A cookie without consent is one we should not have, so it does not count.
    document.cookie = "shai-color-mode=light; Path=/";
    prefersDark(true);
    await show();
    expect(page.dataset.theme).toBe("dark");
    expect(screen.getByRole("button", { name: "Switch to light mode" })).toBeInTheDocument();
  });

  it("saves nothing before the visitor agrees", async () => {
    prefersDark(false);
    await show();
    press("Switch to dark mode");
    expect(page).toHaveClass("dark");
    expect(document.cookie).toBe("");
    expect(screen.getByRole("dialog", { name: "Remember theme" })).toBeInTheDocument();
    press("Remember");
    expect(document.cookie).toContain("shai-color-mode=dark");
    expect(window.localStorage.getItem(CONSENT)).toBe("granted");
  });

  it("takes no for an answer, once", async () => {
    prefersDark(false);
    await show();
    press("Switch to dark mode");
    press("No thanks");
    expect(page.dataset.theme).toBe("dark");
    expect(document.cookie).toBe("");
    press("Switch to light mode");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(document.cookie).toBe("");
  });

  it("still switches when the browser blocks storage", async () => {
    vi.spyOn(window.localStorage, "getItem").mockImplementation(() => { throw new DOMException("Denied", "SecurityError"); });
    vi.spyOn(window.localStorage, "setItem").mockImplementation(() => { throw new DOMException("Denied", "SecurityError"); });
    prefersDark(false);
    await show();
    press("Switch to dark mode");
    press("Remember");
    expect(page.dataset.theme).toBe("dark");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
