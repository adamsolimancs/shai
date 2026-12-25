import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import Headshot from "@/components/ui/Headshot";
import RemoteImage from "@/components/ui/RemoteImage";
import TeamLogo from "@/components/ui/TeamLogo";
import { teamByAbbreviation } from "@/lib/teams";

const images = (container: HTMLElement) => container.querySelectorAll("img");
const lakers = teamByAbbreviation("LAL");

afterEach(() => vi.restoreAllMocks());

describe("a picture that does not load", () => {
  it("leaves a player's initials", () => {
    const { container } = render(<Headshot playerId={1629029} name="Luka Dončić" />);
    expect(container).toHaveTextContent("");
    fireEvent.error(images(container)[0]);
    expect(images(container)).toHaveLength(0);
    expect(container).toHaveTextContent("LD");
  });

  it("leaves a team's abbreviation", () => {
    const { container } = render(<TeamLogo team={lakers} />);
    fireEvent.error(images(container)[0]);
    expect(images(container)).toHaveLength(0);
    expect(container).toHaveTextContent("LAL");
  });

  it("leaves nothing in a news story", () => {
    const { container } = render(<RemoteImage src="https://example.com/photo.jpg" />);
    // The publisher does not need to know which page it was seen on.
    expect(images(container)[0]).toHaveAttribute("referrerpolicy", "no-referrer");
    fireEvent.error(images(container)[0]);
    expect(container).toBeEmptyDOMElement();
  });

  // The server's HTML starts the download, so it can fail before React is listening.
  it.each([
    ["headshot", <Headshot key="1" playerId={1} name="Joe Fulks" />, "JF"],
    ["logo", <TeamLogo key="2" team={lakers} />, "LAL"],
    ["story photo", <RemoteImage key="3" src="https://example.com/photo.jpg" />, ""],
  ])("is noticed when a %s failed before the page was ready", async (_name, picture, left) => {
    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(true);
    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(0);
    vi.spyOn(HTMLImageElement.prototype, "currentSrc", "get").mockReturnValue("https://example.com/photo.jpg");
    const { container } = render(picture);
    await act(async () => {});
    expect(images(container)).toHaveLength(0);
    expect(container.textContent).toBe(left);
  });
});

it("shows letters, not today's logo, for a club that no longer has that name", () => {
  const { container } = render(<TeamLogo abbreviation="SEA" />);
  expect(images(container)).toHaveLength(0);
  expect(container).toHaveTextContent("SEA");
});
