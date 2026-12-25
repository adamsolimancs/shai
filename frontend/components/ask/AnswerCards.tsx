import { isSafeAddress } from "@/components/ask/conversation";
import GameTile from "@/components/games/GameTile";
import Headlines from "@/components/news/Headlines";
import Headshot from "@/components/ui/Headshot";
import Link from "@/components/ui/Link";
import TeamLogo from "@/components/ui/TeamLogo";
import VideoGrid from "@/components/videos/VideoGrid";
import type { AssistantCard } from "@/lib/assistant/protocol";
import { formatDate } from "@/lib/dates";
import { toGameView } from "@/lib/games";
import { teamById } from "@/lib/teams";
import { videoCards } from "@/lib/videos";

type Card<T extends AssistantCard["type"]> = Extract<AssistantCard, { type: T }>;

const ofType = <T extends AssistantCard["type"]>(cards: AssistantCard[], type: T) => cards.filter((card): card is Card<T> => card.type === type);

function gameView({ gameId, date, status, startTime, away, home }: Card<"game">) {
  return toGameView({
    game_id: gameId, date, season: "", status, start_time: startTime,
    away_team_id: away.teamId, away_team_name: away.name, away_team_abbreviation: away.abbreviation, away_team_score: away.score,
    home_team_id: home.teamId, home_team_name: home.name, home_team_abbreviation: home.abbreviation, home_team_score: home.score,
  });
}

// The players, teams, games, stories and videos an answer links to, drawn as they are
// everywhere else on the site.
export default function AnswerCards({ cards }: { cards: AssistantCard[] }) {
  const safe = cards.filter((card) => isSafeAddress(card.href));
  const names = safe.filter((card) => card.type === "player" || card.type === "team");
  const games = ofType(safe, "game");
  const stories = ofType(safe, "story");
  const videos = videoCards(ofType(safe, "video").map(({ videoId, title, channel, href, publishedAt }) => ({ id: videoId, title, channel, url: href, published_at: publishedAt })));
  if (!safe.length) return null;
  return (
    <aside aria-label="In this answer" className="min-w-0 space-y-5">
      {names.length ? (
        <ul className="panel divide-y divide-line overflow-hidden">
          {names.map((card) => (
            <li key={card.href}>
              <Link href={card.href} className="flex min-h-14 items-center gap-3 px-4 py-2.5 hover:bg-highlight focus-visible:-outline-offset-2">
                {card.type === "player" ? <Headshot playerId={card.playerId} name={card.name} width={36} /> : <TeamLogo team={teamById(card.teamId)} size={32} />}
                <span className="min-w-0">
                  <span className="block truncate font-medium">{card.name}</span>
                  {card.detail ? <span className="block truncate text-sm text-muted">{card.detail}</span> : null}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      {games.length ? (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1">
          {games.map((card) => (
            <li key={card.href} className="flex flex-col gap-1.5">
              <p className="text-sm text-muted">{formatDate(card.date, "medium")}</p>
              {/* A tile fills its parent, so it needs one without the date in it. */}
              <div className="flex-1">
                <GameTile game={gameView(card)} />
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {stories.length ? (
        <Headlines articles={stories.map(({ href, title, source, publishedAt }) => ({ id: href, title, url: href, source, published_at: publishedAt ?? "" }))} />
      ) : null}
      {videos.length ? <VideoGrid videos={videos} className="lg:grid-cols-1" /> : null}
    </aside>
  );
}
