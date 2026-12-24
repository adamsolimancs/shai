import { formatDate, isIsoDate } from "@/lib/dates";
import { ordinal, plural } from "@/lib/format";
import type { PlayerBio, PlayerInfo } from "@/lib/types";

export function ageOn(birthdate: string | null | undefined, today: string): number | null {
  const born = birthdate?.slice(0, 10);
  if (!isIsoDate(born)) return null;
  const years = Number(today.slice(0, 4)) - Number(born.slice(0, 4));
  return today.slice(5) >= born.slice(5) ? years : years - 1;
}

// "6-9" -> 6'9"
export function heightText(value: string | null | undefined): string | null {
  const match = value?.trim().match(/^(\d)[-'](\d{1,2})"?$/);
  return match ? `${match[1]}′${match[2]}″` : null;
}

export function draftText(bio: PlayerBio | null): string | null {
  if (!bio?.draft_year) return null;
  // "Round 1, Pick 3", or just "3".
  const pick = Number(bio.draft_pick?.match(/(?:pick\s*)?(\d+)\s*$/i)?.[1]);
  const round = Number(bio.draft_pick?.match(/round\s*(\d)/i)?.[1]);
  if (!pick) return `${bio.draft_year}`;
  return round > 1 ? `Round ${round}, pick ${pick}, ${bio.draft_year}` : `${ordinal(pick)} pick, ${bio.draft_year}`;
}

// The facts under a player's name. Anything unknown is left out rather than shown as a dash.
export function playerFacts(info: PlayerInfo | null, bio: PlayerBio | null, today: string): [label: string, value: string][] {
  const active = info?.roster_status?.toLowerCase() === "active";
  const age = ageOn(info?.birthdate, today);
  const height = heightText(bio?.height);
  const country = info?.country || bio?.country;
  const facts: [string, string | null | undefined | false][] = [
    ["Height", height],
    ["Weight", bio?.weight ? `${bio.weight} lb` : null],
    // A birthdate alone says nothing about whether a retired player is still living.
    [active ? "Age" : "Born", info?.birthdate ? (active && age ? String(age) : formatDate(info.birthdate, "medium")) : null],
    ["From", info?.school || bio?.college],
    ["Country", country],
    ["Drafted", draftText(bio)],
    ["Experience", active && info?.season_experience != null && (info.season_experience > 0 ? plural(info.season_experience, "year") : "Rookie")],
    ["Played", !active && info?.from_year && info.to_year ? `${info.from_year} to ${info.to_year + 1}` : null],
  ];
  return facts.filter((entry): entry is [string, string] => Boolean(entry[1]));
}
