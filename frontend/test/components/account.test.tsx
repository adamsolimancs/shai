import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ hasGoogleOAuthConfigured: true, signIn: vi.fn() }));
const pathname = vi.hoisted(() => ({ current: "/scores" }));
vi.mock("@/auth", () => auth);
vi.mock("next/navigation", () => ({ usePathname: () => pathname.current }));

import GoogleButton from "@/components/account/GoogleButton";
import AccountMenu from "@/components/site/AccountMenu";

afterEach(() => vi.unstubAllGlobals());

describe("GoogleButton", () => {
  beforeEach(() => auth.signIn.mockReset());

  it("starts a Google sign-in that returns to the home page", async () => {
    auth.hasGoogleOAuthConfigured = true;
    render(<GoogleButton label="Continue with Google" />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
    });
    expect(auth.signIn.mock.calls).toEqual([["google", { redirectTo: "/" }]]);
  });

  it("is off, and says so, while Google is not set up", () => {
    auth.hasGoogleOAuthConfigured = false;
    render(<GoogleButton label="Continue with Google" />);
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent(/^Sign-in is off/);
  });
});

describe("AccountMenu", () => {
  const session = (answer: () => Promise<unknown>) => {
    const fetchSpy = vi.fn(answer);
    vi.stubGlobal("fetch", fetchSpy);
    return fetchSpy;
  };
  const answer = (user: unknown) => async () => ({ ok: true, json: async () => (user ? { user } : null) });
  const link = () => screen.getByRole("link");

  it.each([
    [{ name: "LeBron James", email: "fan@example.com" }, "LeBron"],
    [{ name: " ", email: "fan@example.com" }, "fan"],
    [{ name: null, email: null }, "Account"],
  ])("greets %j as %s and leads to the profile", async (user, name) => {
    session(answer(user));
    render(<AccountMenu />);
    expect(await screen.findByText(name)).toBeInTheDocument();
    expect(link()).toHaveAttribute("href", "/profile");
  });

  it.each([
    ["nobody is signed in", answer(null)],
    ["the session cannot be read", async () => ({ ok: false })],
    ["the visitor is offline", async () => { throw new TypeError("Failed to fetch"); }],
  ])("offers to sign in when %s", async (_case, response) => {
    session(response);
    render(<AccountMenu />);
    await act(async () => {});
    expect(link()).toHaveTextContent("Sign in");
    expect(link()).toHaveAttribute("href", "/signin");
  });

  it("looks again after an account page, where the visitor may have changed", async () => {
    const fetchSpy = session(answer({ name: "Fan" }));
    pathname.current = "/scores";
    const { rerender } = render(<AccountMenu />);
    await screen.findByText("Fan");
    pathname.current = "/teams";
    rerender(<AccountMenu />);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    pathname.current = "/logout";
    rerender(<AccountMenu />);
    fetchSpy.mockImplementation(answer(null));
    pathname.current = "/";
    rerender(<AccountMenu />);
    expect(await screen.findByText("Sign in")).toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });
});
