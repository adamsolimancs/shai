import type { Metadata } from "next";
import { Suspense } from "react";

import Stories from "@/components/news/Stories";
import Link from "@/components/ui/Link";
import QuerySelect from "@/components/ui/QuerySelect";
import { Note } from "@/components/ui/Section";
import WakingUp from "@/components/ui/WakingUp";
import { nbaStories, storiesAboutTeam, teamsInNews } from "@/lib/news";
import { getNews } from "@/lib/queries";
import { teamFromSlug, teamFullName, teamHref, type Franchise } from "@/lib/teams";

export const metadata: Metadata = {
  title: "NBA news",
  description: "The latest NBA stories from around the league.",
  alternates: { canonical: "/news" },
  openGraph: { url: "/news" },
};

// Rendered per request from cached stories, so a sleeping backend never gets baked in.
export const dynamic = "force-dynamic";

const MAX_STORIES = 28;

type NewsProps = { searchParams: Promise<{ team?: string | string[] }> };

export default async function NewsPage({ searchParams }: NewsProps) {
  const { team: asked } = await searchParams;
  const team = typeof asked === "string" ? teamFromSlug(asked) : undefined;
  return (
    // The heading and its menu change together, so the page has one place that knows the team.
    <Suspense
      fallback={
        <>
          <NewsHeading team={team} />
          <div className="skeleton h-[36rem] rounded-xl" role="status" aria-label="Loading news" />
        </>
      }
    >
      <News team={team} />
    </Suspense>
  );
}

function NewsHeading({ team, children }: { team?: Franchise; children?: React.ReactNode }) {
  return (
    <div className="mb-6 flex min-h-11 flex-wrap items-center justify-between gap-x-6 gap-y-3 sm:mb-8">
      <h1>{team ? `${team.name} news` : "NBA news"}</h1>
      {children}
    </div>
  );
}

async function News({ team }: { team?: Franchise }) {
  const news = await getNews();
  if (news.state !== "ok") {
    return (
      <>
        <NewsHeading team={team} />
        <WakingUp what="the news" retryAfter={news.state === "down" ? news.retryAfter : undefined} />
      </>
    );
  }
  const all = nbaStories(news.data);
  const stories = (team ? storiesAboutTeam(all, team) : all).slice(0, MAX_STORIES);
  const named = teamsInNews(all);
  // A saved link can name a team that is out of the news today.
  const choices = team && !named.includes(team) ? [team, ...named] : named;
  return (
    <>
      <NewsHeading team={team}>
        {choices.length ? (
          <QuerySelect
            hideLabel
            label="Team"
            name="team"
            value={team?.slug ?? ""}
            fallback=""
            options={[{ value: "", label: "All teams" }, ...choices.map((entry) => ({ value: entry.slug, label: teamFullName(entry) }))]}
          />
        ) : null}
      </NewsHeading>
      {stories.length ? <Stories stories={stories} /> : <Note>{team && all.length ? `No recent stories mention the ${team.name}.` : "No NBA stories right now. Check back later today."}</Note>}
      {team ? (
        <p className="mt-10">
          <Link href={teamHref(team)} className="link tap">{team.name} results, players and schedule</Link>
        </p>
      ) : null}
    </>
  );
}
