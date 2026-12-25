"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS = [
  { href: "/scores", label: "Scores", also: ["/boxscore"] },
  { href: "/teams", label: "Teams", also: [] },
  { href: "/players", label: "Players", also: [] },
  { href: "/news", label: "News", also: [] },
];

export default function SiteNav({ className = "" }: { className?: string }) {
  const pathname = usePathname() ?? "/";
  return (
    <nav aria-label="Main" className={className}>
      <ul className="flex items-stretch gap-1">
        {LINKS.map(({ href, label, also }) => {
          const current = [href, ...also].some((path) => pathname === path || pathname.startsWith(`${path}/`));
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={current ? (pathname === href ? "page" : "true") : undefined}
                className="relative flex h-11 items-center px-3 font-semibold text-muted hover:text-ink aria-[current]:text-ink aria-[current]:after:absolute aria-[current]:after:inset-x-3 aria-[current]:after:bottom-1.5 aria-[current]:after:h-0.5 aria-[current]:after:bg-primary"
              >
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
