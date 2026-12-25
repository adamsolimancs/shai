import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import WakingUp, { RetryQuietly } from "@/components/ui/WakingUp";

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const wait = (seconds: number) => act(() => vi.advanceTimersByTimeAsync(seconds * 1000));

describe("WakingUp", () => {
  // A day of its own for each test, because sections share the time of the last refresh.
  let day = 1;
  beforeEach(() => {
    refresh.mockClear();
    vi.useFakeTimers({ now: Date.UTC(2026, 11, day++) });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("tries again on its own, more slowly each time", async () => {
    render(<WakingUp what="scores" />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading scores");
    await wait(2);
    expect(refresh).toHaveBeenCalledTimes(1);
    await wait(3.9);
    expect(refresh).toHaveBeenCalledTimes(1);
    await wait(0.1);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("waits as long as the backend asked", async () => {
    render(<WakingUp what="scores" retryAfter={30} />);
    await wait(29);
    expect(refresh).not.toHaveBeenCalled();
    await wait(1);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("stops in the end and offers a button", async () => {
    render(<WakingUp what="scores" />);
    for (let tries = 0; tries < 10; tries += 1) await wait(20);
    const calls = refresh.mock.calls.length;
    await wait(300);
    expect(refresh).toHaveBeenCalledTimes(calls);
    act(() => screen.getByRole("button", { name: "Try again" }).click());
    expect(refresh).toHaveBeenCalledTimes(calls + 1);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("refreshes the page once when several sections are waiting", async () => {
    render(<><WakingUp what="scores" /><RetryQuietly /><RetryQuietly /></>);
    await wait(2);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("keeps trying when the computer's clock is set back", async () => {
    render(<WakingUp what="scores" />);
    await wait(2);
    expect(refresh).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() - 3_600_000);
    await wait(4);
    expect(refresh).toHaveBeenCalledTimes(2);
  });
});
