"use client";

import { useEffect, useRef, useState } from "react";

import { teamLogoUrl, type Franchise } from "@/lib/teams";
import { cn } from "@/lib/utils";

type TeamLogoProps = {
  team?: Franchise;
  // Shown when the logo is missing or does not load.
  abbreviation?: string;
  size?: number;
  // "band" is for logos on a team-colored background, which is dark in both themes.
  on?: "page" | "band";
  className?: string;
};

// Decorative: the team's name is always written beside it.
export default function TeamLogo({ team, abbreviation, size = 28, on = "page", className }: TeamLogoProps) {
  const [failed, setFailed] = useState(false);
  const frame = useRef<HTMLSpanElement>(null);

  // An image can fail before React attaches its handler.
  useEffect(() => {
    const broken = [...(frame.current?.querySelectorAll("img") ?? [])].some(
      (image) => image.complete && image.naturalWidth === 0 && image.currentSrc !== "",
    );
    if (broken) queueMicrotask(() => setFailed(true));
  }, []);

  const box = { width: size, height: size };
  if (!team || failed) {
    return (
      <span
        aria-hidden="true"
        style={{ ...box, fontSize: Math.max(9, Math.round(size * 0.32)) }}
        className={cn(
          "inline-flex shrink-0 items-center justify-center rounded font-semibold leading-none",
          on === "band" ? "bg-white/15 text-white" : "bg-sunken text-muted",
          className,
        )}
      >
        {(team?.abbreviation ?? abbreviation ?? "").slice(0, 3)}
      </span>
    );
  }

  // Both versions are in the page and CSS picks one. Lazy loading means the hidden one is
  // never downloaded.
  const logo = (theme: "light" | "dark", visibility: string) => (
    // eslint-disable-next-line @next/next/no-img-element -- already sized by the CDN
    <img
      src={teamLogoUrl(team, theme)}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      className={cn("size-full object-contain", visibility)}
    />
  );
  return (
    <span ref={frame} style={box} className={cn("inline-block shrink-0", className)}>
      {on === "band" ? (
        logo("dark", "")
      ) : (
        <>
          {logo("light", "dark:hidden")}
          {logo("dark", "hidden dark:block")}
        </>
      )}
    </span>
  );
}
