import { render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

import GameTime from "@/components/ui/GameTime";

describe("GameTime", () => {
  it("is Eastern in the server's page and the visitor's own time in the browser", () => {
    const time = <GameTime start="2026-12-24T00:30:00Z" date="2026-12-23" />;
    expect(renderToString(time)).toMatch(/7:30\sPM EST/);
    render(time);
    const own = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(new Date("2026-12-24T00:30:00Z"));
    expect(screen.getByRole("time")).toHaveTextContent(own.replace(/\s/g, " "));
  });

  // Midnight UTC on the game's own date is 7 or 8 the evening before in New York.
  it.each([[null], ["2026-12-23T00:00:00Z"], ["soon"]])("does not print the placeholder %s as a tip-off", (start) => {
    const { container } = render(<GameTime start={start} date="2026-12-23" />);
    expect(container).toHaveTextContent("Time to be set");
  });
});
