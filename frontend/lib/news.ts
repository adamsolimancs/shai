import { easternDate } from "@/lib/dates";
import { mentionsPlayer, mentionsTeam, teamsIn } from "@/lib/mentions";
import { TEAMS, teamFullName, type Franchise } from "@/lib/teams";
import type { NewsArticle } from "@/lib/types";

// The feeds behind the news list cover every sport and carry sportsbook promotions. ESPN
// and CBS both file NBA stories under /nba/, which is a firmer test than reading titles.
const SECTIONED_HOSTS = /(^|\.)(espn\.com|cbssports\.com)$/;
const PROMOTION = /\b(bonus|promo) codes?\b|\bbetting promos?\b|\bbest bets\b/i;

export function isNbaStory(article: NewsArticle): boolean {
  if (PROMOTION.test(article.title)) return false;
  try {
    const { hostname, pathname, protocol, username, password } = new URL(article.url);
    if (protocol !== "https:" && protocol !== "http:") return false;
    // "https://espn.com@example.com" is not ESPN.
    if (username || password) return false;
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

// Most feeds send no picture. One that is not a secure web address counts as none.
export const storyImage = (article: NewsArticle) => (article.image_url && /^https:\/\//i.test(article.image_url) ? article.image_url : null);

export const storiesAboutTeam = (articles: NewsArticle[], team: Franchise) =>
  articles.filter((article) => mentionsTeam(team, article.title, article.summary));

export const storiesAboutPlayer = (articles: NewsArticle[], name: string) =>
  articles.filter((article) => mentionsPlayer(name, article.title, article.summary));

// The teams there is something to read about, by name.
export function teamsInNews(articles: NewsArticle[]): Franchise[] {
  const named = new Set(articles.flatMap((article) => teamsIn(article.title, article.summary)));
  return TEAMS.filter((team) => named.has(team)).sort((a, b) => teamFullName(a).localeCompare(teamFullName(b)));
}

// Stories by the league's calendar day, in the order they came. An undated story has no day.
export function storiesByDay(articles: NewsArticle[]): { date: string; stories: NewsArticle[] }[] {
  const days = Map.groupBy(articles, ({ published_at }) => {
    const at = new Date(published_at ?? NaN);
    return Number.isNaN(at.getTime()) ? "" : easternDate(at);
  });
  return [...days].map(([date, stories]) => ({ date, stories }));
}
