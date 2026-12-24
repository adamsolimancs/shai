"use client";

import { useEffect, useRef, useState } from "react";

// A photo from someone else's site. If it does not load it leaves no hole.
export default function RemoteImage({ src, className }: { src: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    if (image.current?.complete && image.current.naturalWidth === 0) queueMicrotask(() => setFailed(true));
  }, []);
  if (failed) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- publishers' hosts are not known ahead of time
    <img ref={image} src={src} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)} className={className} />
  );
}
