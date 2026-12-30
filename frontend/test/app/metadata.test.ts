import { describe, expect, it } from "vitest";

import robots from "@/app/robots";
import sitemap from "@/app/sitemap";
import { TEAMS } from "@/lib/teams";

const site = "https://shaistats.vercel.app";

describe("what search engines are told", () => {
  it("lists every public page and all 30 teams at their final addresses", () => {
    const urls = sitemap().map((entry) => entry.url);
    expect(urls.slice(0, 6)).toEqual([`${site}/`, `${site}/scores`, `${site}/teams`, `${site}/players`, `${site}/news`, `${site}/videos`]);
    expect(urls.slice(6)).toEqual(TEAMS.map((team) => `${site}/teams/${team.slug}`));
    expect(new Set(urls).size).toBe(36);
  });

  it("keeps crawlers out of the API and away from links that ask a question, and points to the sitemap", () => {
    // A crawler that runs scripts would spend one of the day's questions on each link. The page itself is fine.
    expect(robots()).toMatchObject({ rules: { allow: "/", disallow: ["/api/", "/ask?"] }, sitemap: `${site}/sitemap.xml` });
  });
});
