import { describe, expect, it } from "vitest";

import { nbaStories, storiesByDay, storyImage } from "@/lib/news";
import { timeAgo } from "@/lib/timeAgo";
import type { NewsArticle, Video } from "@/lib/types";
import { videoCards, videoTitle } from "@/lib/videos";

const now = Date.parse("2026-12-25T08:00:00Z");
const video = (over: Partial<Video>): Video => ({ id: "3XmcpEWDFac", title: "A video", channel: "NBA", url: "https://www.youtube.com/watch?v=3XmcpEWDFac", published_at: "2026-12-25T02:02:20Z", ...over });

describe("video titles", () => {
  it.each([
    ["🚨 REACTION to Karl-Anthony Towns' $220M extension with New York Knicks | NBA on ESPN", "REACTION to Karl-Anthony Towns' $220M extension with New York Knicks"],
    ["Perk urges Knicks to make a trade 👀 | SportsCenter", "Perk urges Knicks to make a trade | SportsCenter"],
    ["Hark! Holiday Hoops on the horizon 🎅 Grant Liffmann and Chris Mannix break it down | NBA on NBC", "Hark! Holiday Hoops on the horizon – Grant Liffmann and Chris Mannix break it down"],
    ["‘KD, YOU DON’T NEED NIKE’ 👀 Perk on LeBron", "‘KD, YOU DON’T NEED NIKE’ – Perk on LeBron"],
    ["NBA Christmas Day Mic'd Up Moments You Need To HEAR 🎄🎙️", "NBA Christmas Day Mic'd Up Moments You Need To HEAR"],
    ["DEBATING BEST Game 🤔 + Shams' update", "DEBATING BEST Game + Shams' update"],
    ["Pistons vs. Thunder | Highlights | 12/22/26", "Pistons vs. Thunder | Highlights | 12/22/26"],
    ["2K™ ratings 🇫🇷", "2K™ ratings"],
    ["🔥🔥🔥", "🔥🔥🔥"],
  ])("%s", (title, expected) => expect(videoTitle(title)).toBe(expected));
});

describe("video cards", () => {
  it("drops ids that are not YouTube's and repeats, newest first", () => {
    const cards = videoCards([video({ published_at: "2026-12-24T00:00:00Z" }), video({ id: "NuPRnMOKny8" }), video({}), video({ id: '"><script>' }), video({ id: "../evil/abcd" }), video({ id: "" })], now);
    expect(cards.map((card) => card.id)).toEqual(["NuPRnMOKny8", "3XmcpEWDFac"]);
  });

  it("builds every address from the id, whatever the feed says", () => {
    const [card] = videoCards([video({ url: "javascript:alert(1)", thumbnail_url: "https://evil.example/x.jpg" })], now);
    expect(card).toEqual({
      id: "3XmcpEWDFac", title: "A video", channel: "NBA", ago: "5 hours ago",
      url: "https://www.youtube.com/watch?v=3XmcpEWDFac", thumbnail: "https://i.ytimg.com/vi/3XmcpEWDFac/hqdefault.jpg",
    });
  });
});

it.each([
  ["2026-12-25T07:59:40Z", "Just now"],
  ["2026-12-25T09:00:00Z", "Just now"],
  ["2026-12-25T07:59:00Z", "1 minute ago"],
  ["2026-12-25T07:00:00Z", "1 hour ago"],
  ["2026-12-24T07:00:00Z", "1 day ago"],
  ["2026-12-18T09:00:00Z", "6 days ago"],
  ["2026-12-18T04:00:00Z", "Dec 17"],
  ["soon", ""],
  [null, ""],
])("says how long ago %s was", (at, expected) => expect(timeAgo(at, now)).toBe(expected));

describe("stories", () => {
  const story = (over: Partial<NewsArticle>): NewsArticle => ({ id: "1", source: "ESPN", title: "Story", url: "https://example.com/1", ...over });

  it("drops a link that hides where it goes, and pictures that are not on the secure web", () => {
    expect(nbaStories([story({ url: "https://espn.com@example.com/nba/" })])).toEqual([]);
    expect(storyImage(story({ image_url: "https://example.com/a.jpg" }))).toBe("https://example.com/a.jpg");
    for (const image_url of ["http://example.com/a.jpg", "data:image/svg+xml,x", "", null]) expect(storyImage(story({ image_url }))).toBeNull();
  });

  it("groups by the league's day, and keeps undated stories apart", () => {
    const days = storiesByDay([story({ published_at: "2026-12-25T04:30:00Z" }), story({ published_at: "2026-12-24T12:00:00Z" }), story({ published_at: null })]);
    expect(days.map(({ date, stories }) => [date, stories.length])).toEqual([["2026-12-24", 2], ["", 1]]);
  });
});
