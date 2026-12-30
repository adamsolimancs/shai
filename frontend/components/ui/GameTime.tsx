"use client";

import { tipOff } from "@/lib/dates";
import { useVisitorsZone } from "@/lib/useVisitorsZone";

const format = (start: Date, timeZone?: string) =>
  new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone, timeZoneName: "short" }).format(start);

type GameTimeProps = { start: string | null; date: string };

export default function GameTime({ start, date }: GameTimeProps) {
  const known = tipOff(start, date);
  const text = useVisitorsZone((timeZone) => (known ? format(known, timeZone) : ""));
  return known ? <time dateTime={start as string}>{text}</time> : <>Time to be set</>;
}
