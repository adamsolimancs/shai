import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import DatePicker from "@/components/games/DatePicker";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const field = () => screen.getByLabelText<HTMLInputElement>("Go to a date");
const set = (value: string) => fireEvent.change(field(), { target: { value } });
const typeKey = (key: string, value: string) => {
  fireEvent.keyDown(field(), { key });
  set(value);
};

describe("DatePicker", () => {
  beforeEach(() => {
    push.mockReset();
    render(<DatePicker value="2026-12-24" />);
  });

  it("opens a day picked from the calendar at once, and only once", () => {
    set("2026-12-20");
    fireEvent.blur(field());
    expect(push.mock.calls).toEqual([["/scores?date=2026-12-20"]]);
  });

  it.each(["Enter", "leaving the field"])("waits for %s when a date is typed", (end) => {
    // What the browser reports while someone types 11/01/1996 over 12/24/2026.
    typeKey("1", "2026-01-24");
    typeKey("1", "2026-11-24");
    typeKey("0", "2026-11-24");
    typeKey("1", "2026-11-01");
    for (const [key, year] of [["1", "0001"], ["9", "0019"], ["9", "0199"], ["6", "1996"]]) typeKey(key, `${year}-11-01`);
    expect(push).not.toHaveBeenCalled();
    if (end === "Enter") fireEvent.keyDown(field(), { key: "Enter" });
    else fireEvent.blur(field());
    expect(push.mock.calls).toEqual([["/scores?date=1996-11-01"]]);
  });

  it("goes back to opening at once when the pointer takes over", () => {
    typeKey("ArrowUp", "2027-01-24");
    fireEvent.pointerDown(field());
    set("2026-12-10");
    expect(push.mock.calls).toEqual([["/scores?date=2026-12-10"]]);
  });

  it("starts with the first season on file, October 1996", () => {
    expect(field()).toHaveAttribute("min", "1996-10-01");
    set("1996-09-30");
    set("0002-12-24");
    set("");
    expect(push).not.toHaveBeenCalled();
    set("1996-10-01");
    expect(push).toHaveBeenCalledWith("/scores?date=1996-10-01");
  });
});
