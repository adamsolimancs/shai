import { beforeEach, describe, expect, it, vi } from "vitest";

const nbaFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/nbaApi", async (original) => ({ ...(await original<object>()), nbaFetch }));

import { GET } from "@/app/api/search/suggestions/route";
import { NbaApiError } from "@/lib/nbaApi";

const search = (query: string, signal?: AbortSignal) => GET(new Request(`http://localhost/api/search/suggestions?${query}`, { signal }));

describe("GET /api/search/suggestions", () => {
  beforeEach(() => {
    nbaFetch.mockReset();
    nbaFetch.mockResolvedValue([{ type: "player", id: 2544 }]);
  });

  it.each(["", "q=", "q=l", "q=%20l%20"])("does not ask the backend about %j", async (query) => {
    const response = await search(query);
    expect([response.status, await response.json()]).toEqual([200, []]);
    expect(nbaFetch).not.toHaveBeenCalled();
  });

  it.each([["", 8], ["&limit=5", 5], ["&limit=0", 1], ["&limit=-4", 1], ["&limit=9999", 20], ["&limit=2.9", 2], ["&limit=abc", 8]])(
    "with %j asks for %i", async (extra, limit) => {
      await search(`q=le${extra}`);
      expect(nbaFetch.mock.calls[0][0]).toBe(`/v1/search/suggestions?q=le&limit=${limit}`);
    });

  it("keeps the query inside its own parameter", async () => {
    await search(`q=${encodeURIComponent("a&limit=500#Dončić")}`);
    expect(nbaFetch.mock.calls[0][0]).toBe("/v1/search/suggestions?q=a%26limit%3D500%23Don%C4%8Di%C4%87&limit=8");
  });

  it("passes on a rate limit with its wait, but only a wait in seconds", async () => {
    nbaFetch.mockRejectedValueOnce(new NbaApiError("Too many requests.", 429, "30"));
    const limited = await search("q=le");
    expect([limited.status, limited.headers.get("Retry-After")]).toEqual([429, "30"]);
    nbaFetch.mockRejectedValueOnce(new NbaApiError("Too many requests.", 429, "Fri, 25 Dec 2026 00:00:00 GMT"));
    expect((await search("q=le")).headers.get("Retry-After")).toBeNull();
  });

  it.each([new NbaApiError("The database is not available.", 503), new TypeError("fetch failed")])(
    "answers 502 to %s", async (error) => {
      nbaFetch.mockRejectedValueOnce(error);
      expect((await search("q=le")).status).toBe(502);
    });

  it("stops quietly when the visitor has typed on", async () => {
    const controller = new AbortController();
    nbaFetch.mockImplementationOnce(async () => {
      controller.abort();
      throw new DOMException("Aborted", "AbortError");
    });
    expect((await search("q=le", controller.signal)).status).toBe(499);
  });
});
