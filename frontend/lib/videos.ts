import { mentionsPlayer, mentionsTeam } from "@/lib/mentions";
import type { Franchise } from "@/lib/teams";
import { timeAgo } from "@/lib/timeAgo";
import type { Video } from "@/lib/types";

const VIDEO_ID = /^[\w-]{11}$/;
// Every emoji with its joiners, colors and flags, but not ©, ® or ™.
const EMOJI = String.raw`(?:(?![©®™])[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\u{FE0F}\u{200D}\u{20E3}]\s*)+`;
const EMOJI_ANYWHERE = new RegExp(EMOJI, "gu");
// "On the horizon 🎅 Grant Liffmann breaks it down": the emoji stood where a dash would.
const EMOJI_BETWEEN_WORDS = new RegExp(String.raw`(?<=[\p{L}\p{N}’'”"])\s+${EMOJI}(?=[\p{L}\p{N}‘'“"])`, "gu");
// "| NBA on ESPN" at the end repeats the channel's name, which is shown below the title.
const CHANNEL_SUFFIX = /\s*\|\s*(?:NBA|NBA TV|NBA on (?:ESPN|NBC))\s*$/i;

export function videoTitle(title: string): string {
  const words = title.replace(EMOJI_BETWEEN_WORDS, " – ").replace(EMOJI_ANYWHERE, " ").replace(/\s+/g, " ").trim();
  return words.replace(CHANNEL_SUFFIX, "") || words || title;
}

// What a page needs to show one video. Plain text, ready for the browser.
export type VideoCard = { id: string; title: string; channel: string; ago: string; url: string; thumbnail: string };

// The addresses are built from the checked id, so nothing in the feed can point elsewhere.
export function videoCards(videos: Video[], now = Date.now()): VideoCard[] {
  const seen = new Set<string>();
  return videos
    .filter((video) => VIDEO_ID.test(video.id) && !seen.has(video.id) && Boolean(seen.add(video.id)))
    .sort((a, b) => (b.published_at ?? "").localeCompare(a.published_at ?? ""))
    .map(({ id, title, channel, published_at }) => ({
      id,
      title: videoTitle(title),
      channel,
      ago: timeAgo(published_at, now),
      url: `https://www.youtube.com/watch?v=${id}`,
      thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    }));
}

export const videosAboutTeam = (videos: Video[], team: Franchise) => videos.filter((video) => mentionsTeam(team, video.title));

export const videosAboutPlayer = (videos: Video[], name: string) => videos.filter((video) => mentionsPlayer(name, video.title));
