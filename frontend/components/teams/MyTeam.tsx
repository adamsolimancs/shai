"use client";

import { useState, useSyncExternalStore } from "react";

import GameTime from "@/components/ui/GameTime";
import Link from "@/components/ui/Link";
import TeamLogo from "@/components/ui/TeamLogo";
import { formatDate } from "@/lib/dates";
import { TEAMS, teamById, teamFullName, teamHref } from "@/lib/teams";

export type TeamBrief = {
  id: number;
  record?: string;
  // "3rd in the West"
  place?: string;
  streak?: string;
  last?: { gameId: string; date: string; text: string; won: boolean };
  // Its newest game, once that has started and until its score is in.
  awaiting?: { date: string; text: string };
  next?: { date: string; start: string | null; text: string };
};

const KEY = "shai-my-team";
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
};
const read = () => {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
};

const BY_NAME = [...TEAMS].sort((a, b) => teamFullName(a).localeCompare(teamFullName(b)));

export default function MyTeam({ briefs }: { briefs: TeamBrief[] }) {
  const saved = useSyncExternalStore(subscribe, read, () => null);
  // Holds the choice for this visit when the browser does not allow storage.
  const [chosen, setChosen] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const team = teamById(Number(saved ?? chosen ?? 0));

  const choose = (value: string) => {
    if (!value) return;
    setChosen(value);
    setChanging(false);
    try {
      window.localStorage.setItem(KEY, value);
    } catch {
      // Kept in state instead.
    }
    listeners.forEach((listener) => listener());
  };

  if (!team || changing) {
    return (
      <div className="panel flex min-h-44 flex-col justify-center gap-3 p-5">
        <label htmlFor="my-team" className="font-medium">Follow a team</label>
        <p className="text-sm text-muted">Its record, last result and next game will show here on this device.</p>
        <select id="my-team" className="field" value={team ? String(team.id) : ""} onChange={(event) => choose(event.target.value)}>
          <option value="" disabled>Choose a team</option>
          {BY_NAME.map((entry) => (
            <option key={entry.id} value={entry.id}>{teamFullName(entry)}</option>
          ))}
        </select>
      </div>
    );
  }

  const brief = briefs.find((entry) => entry.id === team.id);
  const standing = [brief?.record, brief?.place].filter(Boolean).join(", ");
  return (
    <div className="panel relative min-h-44 overflow-hidden p-5">
      <span className="team-key absolute inset-y-0 left-0 w-1.5" style={{ "--key-light": team.key.light, "--key-dark": team.key.dark } as React.CSSProperties} aria-hidden="true" />
      <div className="flex items-start gap-3.5">
        <TeamLogo team={team} size={48} />
        <div className="min-w-0 flex-1">
          <Link href={teamHref(team)} className="name-link text-lg leading-tight">{teamFullName(team)}</Link>
          {standing ? <p className="text-sm text-muted">{standing}</p> : null}
        </div>
        <button type="button" className="link tap text-sm" onClick={() => setChanging(true)}>Change</button>
      </div>
      <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
        {brief?.streak ? <><dt className="text-muted">Streak</dt><dd>{brief.streak}</dd></> : null}
        {brief?.last ? (
          <>
            <dt className="text-muted">Last</dt>
            <dd>
              <Link href={`/boxscore/${brief.last.gameId}`} className="link">{brief.last.text}</Link>, {formatDate(brief.last.date, "short")}
            </dd>
          </>
        ) : null}
        {brief?.awaiting ? (
          <>
            <dt className="text-muted">Awaiting score</dt>
            <dd>{brief.awaiting.text}, {formatDate(brief.awaiting.date, "short")}</dd>
          </>
        ) : null}
        {brief?.next ? (
          <>
            <dt className="text-muted">Next</dt>
            <dd>
              {brief.next.text}, {formatDate(brief.next.date, "weekdayShort")}, <GameTime start={brief.next.start} date={brief.next.date} />
            </dd>
          </>
        ) : null}
      </dl>
    </div>
  );
}
