import type { Metadata } from "next";

import { StorySource } from "@/components/news/Headlines";
import RemoteImage from "@/components/ui/RemoteImage";
import { Note } from "@/components/ui/Section";
import WakingUp from "@/components/ui/WakingUp";
import { nbaStories, storyTitle } from "@/lib/news";
import { getNews } from "@/lib/queries";

export const metadata: Metadata = {
  title: "NBA news",
  description: "The latest NBA stories from around the league.",
  alternates: { canonical: "/news" },
  openGraph: { url: "/news" },
};

// Rendered per request from cached stories, so a sleeping backend never gets baked in.
export const dynamic = "force-dynamic";

export default async function NewsPage() {
  const news = await getNews();
  return (
    <>
      <h1 className="mb-6 text-3xl font-extrabold">NBA news</h1>
      {news.state === "ok" ? <Stories stories={nbaStories(news.data).slice(0, 24)} /> : <WakingUp what="the news" retryAfter={news.state === "down" ? news.retryAfter : undefined} />}
    </>
  );
}

function Stories({ stories }: { stories: ReturnType<typeof nbaStories> }) {
  if (!stories.length) return <Note>No NBA stories right now. Check back later today.</Note>;
  return (
    <ul className="grid gap-x-10 md:grid-cols-2">
      {stories.map((story) => (
        <li key={story.id} className="border-t border-line py-5">
          <article className="flex items-start gap-4">
            <div className="min-w-0 flex-1 space-y-1.5">
              <h2 className="text-lg font-bold leading-snug [font-stretch:100%]">
                <a href={story.url} target="_blank" rel="noopener noreferrer" className="underline-offset-3 hover:underline">
                  {storyTitle(story.title)}
                </a>
              </h2>
              {story.summary ? <p className="line-clamp-3 text-sm text-muted">{story.summary}</p> : null}
              <StorySource article={story} />
            </div>
            {story.image_url ? (
              <RemoteImage src={story.image_url} className="aspect-[4/3] w-28 shrink-0 rounded-md bg-sunken object-cover sm:w-36" />
            ) : null}
          </article>
        </li>
      ))}
    </ul>
  );
}
