import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { proxy } from "@/proxy";

const ask = (path: string) => proxy(new NextRequest(`http://localhost${path}`)).headers;

// Next itself answers 500 to these, before any page is asked.
describe("proxy", () => {
  it.each(["/players/%E0%A4%A", "/players/%", "/teams/%FF", "/boxscore/%C3"])("shows %s the not-found page", (path) => {
    expect(ask(path).get("x-middleware-rewrite")).toBe("http://localhost/not-found");
  });

  it.each(["/players/LeBron%20James", "/players/%C4%91uri%C5%A1i%C4%87", "/teams/100%25"])("leaves %s alone", (path) => {
    expect(ask(path).get("x-middleware-next")).toBe("1");
  });
});
