"use client";

import { useEffect, useRef, useState } from "react";

import RemoteImage from "@/components/ui/RemoteImage";
import Player from "@/components/videos/Player";
import { useYouTubeOnly } from "@/components/videos/youtubeOnly";
import { cn } from "@/lib/utils";
import type { VideoCard } from "@/lib/videos";

type VideoGridProps = {
  videos: VideoCard[];
  // Titles sit one level below the heading above the grid.
  heading?: "h2" | "h3";
  className?: string;
};

// Presses anywhere on the card land on its title, which is the one control.
const COVER =
  "text-left after:absolute after:inset-0 after:rounded-lg group-hover:underline underline-offset-3 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-offset-4 focus-visible:after:outline-primary";

export default function VideoGrid({ videos, heading: Heading = "h3", className }: VideoGridProps) {
  const [playing, setPlaying] = useState<VideoCard | null>(null);
  const youTubeOnly = useYouTubeOnly();
  const cards = useRef(new Map<string, HTMLElement>());
  const keep = (id: string) => (element: HTMLElement | null) => {
    if (element) cards.current.set(id, element);
    else cards.current.delete(id);
  };

  const close = () => {
    // The button that opened a refused video is a link by now, so the browser cannot return to it.
    if (playing) cards.current.get(playing.id)?.focus();
    setPlaying(null);
  };

  return (
    <>
      <ul className={cn("grid gap-x-6 gap-y-5 sm:grid-cols-2 sm:gap-y-8", className)}>
        {videos.map((video) => {
          const away = youTubeOnly.has(video.id);
          return (
            <li key={video.id} className="group relative flex gap-4 sm:flex-col sm:gap-3">
              <div className="relative aspect-video w-36 shrink-0 self-start overflow-hidden rounded-lg bg-sunken not-has-[img]:hidden sm:w-full">
                {/* The picture is 4:3 with black bars, which this frame cuts off. */}
                <RemoteImage src={video.thumbnail} className="size-full object-cover" />
                {away ? null : (
                  <span className="absolute bottom-2 left-2 grid size-7 place-items-center rounded-full bg-[#0b1424]/85 text-white group-hover:bg-[#1746a2] sm:size-9" aria-hidden="true">
                    <svg viewBox="0 0 12 12" className="ml-px size-3 sm:size-3.5" fill="currentColor">
                      <path d="M2.5 1.2v9.6L10.5 6z" />
                    </svg>
                  </span>
                )}
              </div>
              <div className="min-w-0 flex-1 space-y-1">
                <Heading className="text-[0.9375rem] font-medium leading-snug tracking-normal text-pretty wrap-break-word">
                  {away ? (
                    <a ref={keep(video.id)} href={video.url} target="_blank" rel="noopener noreferrer" className={COVER}>
                      {video.title}
                    </a>
                  ) : (
                    <button ref={keep(video.id)} type="button" aria-haspopup="dialog" onClick={() => setPlaying(video)} className={COVER}>
                      <span className="sr-only">Play </span>
                      {video.title}
                    </button>
                  )}
                </Heading>
                <p className="text-sm text-muted">
                  {[video.channel, video.ago].filter(Boolean).join(", ")}
                  {away ? <span className="block">Plays on YouTube</span> : null}
                </p>
              </div>
            </li>
          );
        })}
      </ul>
      {playing ? <VideoDialog key={playing.id} video={playing} onClose={close} /> : null}
    </>
  );
}

function VideoDialog({ video, onClose }: { video: VideoCard; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-labelledby="video-title"
      onClose={onClose}
      // The panel fills the dialog, so a press on the dialog itself landed on the backdrop.
      onClick={(event) => {
        if (event.target === event.currentTarget) dialog.current?.close();
      }}
      // Never taller than the window, whatever its shape: the picture's width follows the height left for it.
      className="m-auto w-[min(calc(100%-1.5rem),64rem,calc((100dvh-11rem)*16/9))] min-w-[min(20rem,calc(100%-1.5rem))] max-w-none bg-transparent text-ink backdrop:bg-backdrop"
    >
      <div className="panel overflow-hidden shadow-popover">
        <div className="flex items-start gap-3 py-2 pl-4 pr-2 sm:pl-5">
          <h2 id="video-title" className="line-clamp-2 min-w-0 flex-1 self-center text-base leading-snug sm:text-lg">
            {video.title}
          </h2>
          <button type="button" onClick={() => dialog.current?.close()} aria-label="Close video" className="icon-button">
            <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" aria-hidden="true">
              <path d="m6 6 12 12M18 6 6 18" />
            </svg>
          </button>
        </div>
        <Player video={video} />
      </div>
    </dialog>
  );
}
