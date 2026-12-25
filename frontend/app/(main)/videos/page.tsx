import type { Metadata } from "next";
import { Suspense } from "react";

import { Note } from "@/components/ui/Section";
import WakingUp from "@/components/ui/WakingUp";
import VideoGrid from "@/components/videos/VideoGrid";
import { getVideos } from "@/lib/queries";
import { videoCards } from "@/lib/videos";

export const metadata: Metadata = {
  title: "NBA videos",
  description: "Recent highlights, interviews and shows from the NBA’s own channels and its broadcasters.",
  alternates: { canonical: "/videos" },
  openGraph: { url: "/videos" },
};

// Rendered per request from a cached list, so a sleeping backend never gets baked in.
export const dynamic = "force-dynamic";

export default function VideosPage() {
  return (
    <>
      <h1 className="mb-6 sm:mb-8">NBA videos</h1>
      <Suspense fallback={<div className="skeleton h-[36rem] rounded-xl" role="status" aria-label="Loading videos" />}>
        <Videos />
      </Suspense>
    </>
  );
}

async function Videos() {
  const videos = await getVideos();
  if (videos.state !== "ok") return <WakingUp what="the videos" retryAfter={videos.state === "down" ? videos.retryAfter : undefined} />;
  const cards = videoCards(videos.data);
  if (!cards.length) return <Note>No videos right now. Check back later today.</Note>;
  return <VideoGrid videos={cards} heading="h2" className="lg:grid-cols-3" />;
}
