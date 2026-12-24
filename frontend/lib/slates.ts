import "server-only";

import { easternDate, easternHour } from "@/lib/dates";
import { describeFreshness, type Freshness } from "@/lib/freshness";
import { groupByDate, latestFinishedSlate, type Slate } from "@/lib/games";
import { getLatestGames, getRollingSlate } from "@/lib/queries";
import { isOffseasonDate } from "@/lib/seasonMode";
import type { Down } from "@/lib/statsCache";

export type CurrentSlates = {
  state: "ok";
  today: string;
  slates: Slate[];
  latest: Slate | null;
  // True once any future game is known. Without it, "no games today" would be a guess.
  scheduleLoaded: boolean;
  freshness: Freshness;
};

// Everything the home and scores pages need to know about "now".
export async function getCurrentSlates(): Promise<CurrentSlates | Down> {
  const now = new Date();
  const today = easternDate(now);
  const rolling = await getRollingSlate();
  if (rolling.state !== "ok") return rolling.state === "down" ? rolling : { state: "down" };

  let slates = groupByDate(rolling.data, today);
  if (!latestFinishedSlate(slates, today)) {
    // Nothing finished in two weeks: a long break, the summer, or results running behind.
    const recent = await getLatestGames();
    if (recent.state === "down") return recent;
    if (recent.state === "ok") slates = groupByDate([...recent.data, ...rolling.data], today);
  }
  return {
    state: "ok",
    today,
    slates,
    latest: latestFinishedSlate(slates, today),
    scheduleLoaded: slates.some((slate) => slate.date > today),
    freshness: describeFreshness(slates, today, easternHour(now), !isOffseasonDate(now)),
  };
}
