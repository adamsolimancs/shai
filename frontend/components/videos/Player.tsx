"use client";

import { useEffect, useRef, useState } from "react";

import RemoteImage from "@/components/ui/RemoteImage";
import { markYouTubeOnly } from "@/components/videos/youtubeOnly";
import type { VideoCard } from "@/lib/videos";

const HOST = "https://www.youtube-nocookie.com";
// Removed, or its owner lets it play on YouTube only.
const REFUSED = new Set([100, 101, 150]);
// The player reports "ready" a moment before it reports that a video is blocked.
const SETTLE_MS = 2_000;
const GIVE_UP_MS = 12_000;

type State = "loading" | "ready" | "refused" | "failed";

function readMessage(data: unknown): { event?: string; info?: unknown } {
  try {
    const message: unknown = typeof data === "string" ? JSON.parse(data) : null;
    return message && typeof message === "object" ? message : {};
  } catch {
    return {};
  }
}

// YouTube's own lookup (oEmbed) answers 200 for videos whose owner blocks them on other
// sites, so only the player knows. It stays behind the thumbnail until it has started or has
// had time to refuse, and an error takes it away. The messages are the ones YouTube's
// iframe_api script exchanges; reading them here keeps that script off our pages.
export default function Player({ video }: { video: VideoCard }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [state, setState] = useState<State>("loading");
  const gone = state === "refused" || state === "failed";

  useEffect(() => {
    if (gone) return;
    let settle: number | undefined;
    const show = () => {
      window.clearTimeout(giveUp);
      setState("ready");
    };
    const giveUp = window.setTimeout(() => setState("failed"), GIVE_UP_MS);
    // The player answers only after it is told that somebody listens.
    const hello = window.setInterval(() => frame.current?.contentWindow?.postMessage(JSON.stringify({ event: "listening", id: video.id }), HOST), 250);

    const onMessage = (message: MessageEvent) => {
      if (message.origin !== HOST || message.source !== frame.current?.contentWindow) return;
      window.clearInterval(hello);
      const { event, info } = readMessage(message.data);
      if (event === "onError") {
        const refused = REFUSED.has(Number(info));
        setState(refused ? "refused" : "failed");
        if (refused) markYouTubeOnly(video.id);
      } else if (event === "onReady") {
        // A browser that does not allow autoplay leaves the player waiting for a press.
        settle ??= window.setTimeout(show, SETTLE_MS);
      } else if (event === "infoDelivery" && (info as { playerState?: number } | null)?.playerState === 1) {
        show();
      }
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      window.clearInterval(hello);
      window.clearTimeout(giveUp);
      window.clearTimeout(settle);
    };
  }, [gone, video.id]);

  return (
    <>
      <div className="relative aspect-video overflow-hidden bg-[#0b1424] text-white">
        {gone ? null : (
          <iframe
            ref={frame}
            src={`${HOST}/embed/${video.id}?autoplay=1&enablejsapi=1&playsinline=1&rel=0&origin=${encodeURIComponent(window.location.origin)}`}
            title={video.title}
            allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
            allowFullScreen
            // YouTube refuses to play when it is not told which site asks.
            referrerPolicy="strict-origin-when-cross-origin"
            className="absolute inset-0 size-full"
          />
        )}
        {state === "ready" ? null : (
          <div className="absolute inset-0 grid place-items-center bg-[#0b1424]">
            <RemoteImage src={video.thumbnail} className="absolute inset-0 size-full object-cover opacity-20" />
            <div role="status" className="relative max-w-sm px-6 text-center font-medium sm:text-lg">
              {state === "loading" ? "Loading video" : state === "refused" ? "This video only plays on YouTube." : "The player didn’t load."}
            </div>
          </div>
        )}
      </div>
      <p className="flex min-h-19 flex-wrap items-center justify-between gap-x-6 gap-y-3 px-4 py-4 sm:min-h-18 sm:px-5">
        <span className="text-sm text-muted">{[video.channel, video.ago].filter(Boolean).join(", ")}</span>
        <a href={video.url} target="_blank" rel="noopener noreferrer" className={gone ? "button button-primary" : "link tap text-sm"}>
          Watch on YouTube
        </a>
      </p>
    </>
  );
}
