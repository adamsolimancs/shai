import { easternDate, formatDate } from "@/lib/dates";
import type { NewsArticle } from "@/lib/types";

// The feeds behind the news list cover every sport and carry sportsbook promotions. ESPN
// and CBS both file NBA stories under /nba/, which is a firmer test than reading titles.
const SECTIONED_HOSTS = /(^|\.)(espn\.com|cbssports\.com)$/;
const PROMOTION = /\b(bonus|promo) codes?\b|\bbetting promos?\b|\bbest bets\b/i;

export function isNbaStory(article: NewsArticle): boolean {
  if (PROMOTION.test(article.title)) return false;
  try {
    const { hostname, pathname, protocol } = new URL(article.url);
    if (protocol !== "https:" && protocol !== "http:") return false;
    return !SECTIONED_HOSTS.test(hostname) || pathname.startsWith("/nba/");
  } catch {
    return false;
  }
}

// Newest first, one entry per link.
export function nbaStories(articles: NewsArticle[]): NewsArticle[] {
  const seen = new Set<string>();
  return articles
    .filter((article) => isNbaStory(article) && !seen.has(article.url) && Boolean(seen.add(article.url)))
    .sort((a, b) => (b.published_at ?? "").localeCompare(a.published_at ?? ""));
}

// Some feeds lead a title with an emoji. The words carry the news.
export function storyTitle(title: string): string {
  return title.replace(/^[\p{Extended_Pictographic}\u{FE0F}\u{200D}\s]+/u, "").trim() || title;
}

export function storyDate(article: NewsArticle): string {
  const published = article.published_at ? new Date(article.published_at) : null;
  return published && !Number.isNaN(published.getTime()) ? formatDate(easternDate(published), "short") : "";
}
