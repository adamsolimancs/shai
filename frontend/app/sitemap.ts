import type { MetadataRoute } from "next";

import { TEAMS, teamHref } from "@/lib/teams";

const SITE_URL = "https://shaistats.vercel.app";
const PUBLIC_ROUTES = ["", "/scores", "/teams", "/players", "/news", "/videos", ...TEAMS.map((team) => teamHref(team))];

export default function sitemap(): MetadataRoute.Sitemap {
  return PUBLIC_ROUTES.map((path) => ({
    url: `${SITE_URL}${path || "/"}`,
    changeFrequency: path === "/news" || path === "/videos" ? "hourly" : "daily",
    priority: path === "" ? 1 : 0.8,
  }));
}
