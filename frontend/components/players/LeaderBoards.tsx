import Headshot from "@/components/ui/Headshot";
import Link from "@/components/ui/Link";
import { decimal } from "@/lib/format";
import { LEADER_LABELS } from "@/lib/leaders";
import type { LeaderStat } from "@/lib/queries";
import type { Leader } from "@/lib/types";

export type Board = { stat: LeaderStat; rows: Leader[] };

type LeaderBoardsProps = {
  boards: Board[];
  // Players per board.
  size: number;
  // Builds the "full list" link for a stat. Left out on the home page, which has one link.
  hrefFor?: (stat: LeaderStat) => string;
};

export default function LeaderBoards({ boards, size, hrefFor }: LeaderBoardsProps) {
  return (
    <ul className="grid gap-x-6 gap-y-10 sm:grid-cols-2 lg:grid-cols-5">
      {boards.map(({ stat, rows }) => {
        const [first, ...rest] = rows.slice(0, size);
        const { title, unit } = LEADER_LABELS[stat];
        return (
          <li key={stat} className="flex min-w-0 flex-col">
            <h3 className="mb-3 flex items-baseline justify-between border-b border-line pb-2.5 text-sm">
              {title}
              {hrefFor ? (
                <Link href={hrefFor(stat)} className="link tap text-xs" aria-label={`Top 50 in ${title.toLowerCase()}`}>
                  Top 50
                </Link>
              ) : null}
            </h3>
            <Link href={`/players/${first.player_id}`} className="group mb-2 flex items-center gap-3">
              <Headshot playerId={first.player_id} name={first.player_name} width={52} />
              <span className="min-w-0 leading-tight">
                <span className="num block text-2xl font-semibold leading-none">
                  {decimal(first.stat_value)}
                  <span className="sr-only"> {unit}</span>
                </span>
                <span className="mt-1 block truncate font-medium underline-offset-3 group-hover:underline">{first.player_name}</span>
                <span className="block text-xs text-muted">{first.team_abbreviation}</span>
              </span>
            </Link>
            <ol start={2} className="text-table">
              {rest.map((row) => (
                <li key={row.player_id} className="flex items-baseline gap-1.5 border-t border-line">
                  <Link href={`/players/${row.player_id}`} className="min-w-0 flex-1 truncate py-3 font-medium underline-offset-3 hover:underline sm:py-1.5">
                    {row.player_name}
                  </Link>
                  <span className="text-xs text-muted">{row.team_abbreviation}</span>
                  <span className="num w-7.5 text-right font-medium">{decimal(row.stat_value)}</span>
                </li>
              ))}
            </ol>
          </li>
        );
      })}
    </ul>
  );
}
