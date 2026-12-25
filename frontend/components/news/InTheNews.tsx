import Headlines from "@/components/news/Headlines";
import Section from "@/components/ui/Section";
import VideoGrid from "@/components/videos/VideoGrid";
import { nbaStories } from "@/lib/news";
import { getNews, getVideos } from "@/lib/queries";
import { dataOr } from "@/lib/statsCache";
import type { NewsArticle, Video } from "@/lib/types";
import { videoCards } from "@/lib/videos";

type InTheNewsProps = {
  stories: (articles: NewsArticle[]) => NewsArticle[];
  videos: (videos: Video[]) => Video[];
  link?: { href: string; label: string };
};

// Stories and videos about one team or player. It is an extra, so when there is nothing to
// show, or nothing could be loaded, the page does not mention it. Always inside a Suspense
// boundary without a fallback: the page never waits for it.
export default async function InTheNews({ stories, videos, link }: InTheNewsProps) {
  const [news, clips] = await Promise.all([getNews(), getVideos()]);
  const articles = stories(nbaStories(dataOr(news, []))).slice(0, 4);
  const cards = videoCards(videos(dataOr(clips, []))).slice(0, 3);
  if (!articles.length && !cards.length) return null;
  return (
    <Section title="In the news" link={articles.length ? link : undefined}>
      <div className="space-y-6">
        {articles.length ? <Headlines articles={articles} /> : null}
        {cards.length ? <VideoGrid videos={cards} className="lg:grid-cols-3" /> : null}
      </div>
    </Section>
  );
}
