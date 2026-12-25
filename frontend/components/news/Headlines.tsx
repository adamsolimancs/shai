import { storyDate, storyTitle } from "@/lib/news";
import type { NewsArticle } from "@/lib/types";

export function StorySource({ article }: { article: NewsArticle }) {
  const date = storyDate(article);
  return (
    <p className="text-sm text-muted">
      {article.source}
      {date ? `, ${date}` : ""}
    </p>
  );
}

export default function Headlines({ articles }: { articles: NewsArticle[] }) {
  return (
    <ul className="grid gap-x-8 lg:grid-cols-2">
      {articles.map((article) => (
        <li key={article.id} className="border-t border-line py-3">
          <a href={article.url} target="_blank" rel="noopener noreferrer" className="name-link leading-snug">
            {storyTitle(article.title)}
          </a>
          <StorySource article={article} />
        </li>
      ))}
    </ul>
  );
}
