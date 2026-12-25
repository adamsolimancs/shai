"use client";

import { useSyncExternalStore } from "react";

import { easternDate, LEAGUE_TIME_ZONE } from "@/lib/dates";

const format = (start: string, timeZone?: string) =>
  new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone, timeZoneName: "short" }).format(
    new Date(start),
  );

const never = () => () => {};

type GameTimeProps = { start: string | null; date: string };

// Eastern time in the page the server sends, the visitor's own time once it loads. Reading
// it as an external store makes React replace the server's text without a mismatch.
export default function GameTime({ start, date }: GameTimeProps) {
  // Some sources send a midnight placeholder. A real tip-off falls on the game's own day.
  const known = Boolean(start && !Number.isNaN(Date.parse(start)) && easternDate(new Date(start)) === date);
  const text = useSyncExternalStore(
    never,
    () => (known ? format(start as string) : ""),
    () => (known ? format(start as string, LEAGUE_TIME_ZONE) : ""),
  );
  return known ? <time dateTime={start as string}>{text}</time> : <>Time to be set</>;
}
