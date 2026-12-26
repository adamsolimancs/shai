"use client";

import { useSyncExternalStore } from "react";

import { LEAGUE_TIME_ZONE } from "@/lib/dates";
import { slateDate, slateTitle, type SlateDay } from "@/lib/slateNames";

const never = () => () => {};

// New York's words in the page the server sends, the visitor's own once it loads. GameTime
// does the same for a tip-off.
const useInVisitorsZone = (write: (timeZone?: string) => string) => useSyncExternalStore(never, () => write(), () => write(LEAGUE_TIME_ZONE));

type SlateTitleProps = {
  slate: SlateDay;
  // When the server put the page together.
  now: string;
  // Used instead of a title with a date in it, where the date is already shown.
  otherwise?: string;
};

export default function SlateTitle({ slate, now, otherwise }: SlateTitleProps) {
  return useInVisitorsZone((timeZone) => slateTitle(slate, new Date(now), timeZone, otherwise));
}

export function SlateDate({ slate, now }: Pick<SlateTitleProps, "slate" | "now">) {
  return useInVisitorsZone((timeZone) => slateDate(slate, new Date(now), timeZone));
}
