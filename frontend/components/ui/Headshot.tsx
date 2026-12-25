"use client";

import { useEffect, useRef, useState } from "react";

import { initials } from "@/lib/format";
import { headshotUrl } from "@/lib/teams";
import { cn } from "@/lib/utils";

type HeadshotProps = {
  playerId: number;
  name: string;
  // Width in pixels. NBA headshots are 260 by 190, so height follows.
  width?: number;
  shape?: "photo" | "circle";
  on?: "page" | "band";
  eager?: boolean;
  className?: string;
};

// Decorative: the player's name is always written beside it.
export default function Headshot({
  playerId,
  name,
  width = 40,
  shape = "circle",
  on = "page",
  eager = false,
  className,
}: HeadshotProps) {
  const [failed, setFailed] = useState(false);
  const image = useRef<HTMLImageElement>(null);

  useEffect(() => {
    if (image.current?.complete && image.current.naturalWidth === 0) queueMicrotask(() => setFailed(true));
  }, []);

  const height = shape === "circle" ? width : Math.round((width * 190) / 260);
  return (
    <span
      style={{ width, height }}
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center overflow-hidden",
        shape === "circle" ? "rounded-full" : "rounded-t-md",
        shape === "circle" || failed ? (on === "band" ? "bg-white/15" : "bg-sunken") : "",
        className,
      )}
    >
      {failed ? (
        <span
          aria-hidden="true"
          style={{ fontSize: Math.max(10, Math.round(height * 0.34)) }}
          className={cn("font-semibold leading-none", on === "band" ? "text-white" : "text-muted")}
        >
          {initials(name)}
        </span>
      ) : (
        // eslint-disable-next-line @next/next/no-img-element -- already sized by the CDN
        <img
          ref={image}
          src={headshotUrl(playerId)}
          alt=""
          width={260}
          height={190}
          loading={eager ? "eager" : "lazy"}
          decoding="async"
          onError={() => setFailed(true)}
          className={cn("size-full object-cover", shape === "circle" && "object-top")}
        />
      )}
    </span>
  );
}
