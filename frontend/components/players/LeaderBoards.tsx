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
    <ul className="grid gap-x-6 gap-y-7 sm:grid-cols-2 lg:grid-cols-5">
      {boards.map(({ stat, rows }) => {
        const [first, ...rest] = rows.slice(0, size);
        const { title, unit } = LEADER_LABELS[stat];
        return (
          <li key={stat} className="flex min-w-0 flex-col border-t-2 border-ink pt-2.5">
            <h3 className="mb-2.5 flex items-baseline justify-between text-sm font-bold">
              {title}
              {hrefFor ? (
                <Link href={hrefFor(stat)} className="link text-xs" aria-label={`Top 50 in ${title.toLowerCase()}`}>
                  Top 50
                </Link>
              ) : null}
            </h3>
            <Link href={`/players/${first.player_id}`} className="group mb-2 flex items-center gap-3">
              <Headshot playerId={first.player_id} name={first.player_name} width={52} />
              <span className="min-w-0 leading-tight">
                <span className="num block text-2xl font-bold leading-none">
                  {decimal(first.stat_value)}
                  <span className="sr-only"> {unit}</span>
                </span>
                <span className="mt-1 block truncate font-semibold underline-offset-3 group-hover:underline">{first.player_name}</span>
                <span className="block text-xs text-muted">{first.team_abbreviation}</span>
              </span>
            </Link>
            <ol start={2} className="text-table">
              {rest.map((row) => (
                <li key={row.player_id} className="flex items-baseline gap-2 border-t border-line py-1.5">
                  <Link href={`/players/${row.player_id}`} className="min-w-0 flex-1 truncate font-medium underline-offset-3 hover:underline">
                    {row.player_name}
                  </Link>
                  <span className="text-xs text-muted">{row.team_abbreviation}</span>
                  <span className="num w-8 text-right font-semibold">{decimal(row.stat_value)}</span>
                </li>
              ))}
            </ol>
          </li>
        );
      })}
    </ul>
  );
}
