"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS = [
  { href: "/scores", label: "Scores", also: ["/boxscore"] },
  { href: "/teams", label: "Teams", also: [] },
  { href: "/players", label: "Players", also: [] },
  { href: "/news", label: "News", also: [] },
  { href: "/videos", label: "Videos", also: [] },
];

export default function SiteNav({ className = "" }: { className?: string }) {
  const pathname = usePathname() ?? "/";
  return (
    <nav aria-label="Main" className={className}>
      <ul className="-mx-2 flex items-stretch min-[22rem]:-mx-2.5 sm:gap-1 md:mx-0">
        {LINKS.map(({ href, label, also }) => {
          const current = [href, ...also].some((path) => pathname === path || pathname.startsWith(`${path}/`));
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={current ? (pathname === href ? "page" : "true") : undefined}
                className="relative flex h-11 items-center px-2 font-medium text-muted after:absolute after:inset-x-2 after:-bottom-px after:h-0.5 hover:text-ink focus-visible:-outline-offset-2 aria-[current]:text-ink aria-[current]:after:bg-accent min-[22rem]:px-2.5 min-[22rem]:after:inset-x-2.5 md:h-16 md:px-3 md:after:inset-x-3"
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
