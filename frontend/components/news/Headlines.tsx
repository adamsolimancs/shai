import { storyTitle } from "@/lib/news";
import { timeAgo } from "@/lib/timeAgo";
import type { NewsArticle } from "@/lib/types";

// `dated` is false below a heading that already names the day.
export function StorySource({ article, dated = true }: { article: NewsArticle; dated?: boolean }) {
  const ago = dated ? timeAgo(article.published_at) : "";
  return (
    <p className="text-sm text-muted">
      {article.source}
      {ago ? `, ${ago}` : ""}
    </p>
  );
}

// Headlines only. Two columns where there is room for them.
export default function Headlines({ articles }: { articles: NewsArticle[] }) {
  return (
    <div className="@container">
      <ul className="grid gap-x-8 @3xl:grid-cols-2">
        {articles.map((article) => (
          <li key={article.id} className="border-t border-line py-3">
            <a href={article.url} target="_blank" rel="noopener noreferrer" className="name-link leading-snug">
              {storyTitle(article.title)}
            </a>
            <StorySource article={article} />
          </li>
        ))}
      </ul>
    </div>
  );
}
