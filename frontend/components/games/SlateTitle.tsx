"use client";

import { slateDate, slateTitle, type SlateDay } from "@/lib/slateNames";
import { useVisitorsZone } from "@/lib/useVisitorsZone";

type SlateTitleProps = {
  slate: SlateDay;
  // When the server put the page together.
  now: string;
  // Used instead of a title with a date in it, where the date is already shown.
  otherwise?: string;
};

export default function SlateTitle({ slate, now, otherwise }: SlateTitleProps) {
  return useVisitorsZone((timeZone) => slateTitle(slate, new Date(now), timeZone, otherwise));
}

export function SlateDate({ slate, now }: Pick<SlateTitleProps, "slate" | "now">) {
  return useVisitorsZone((timeZone) => slateDate(slate, new Date(now), timeZone));
}
