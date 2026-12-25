import { useId, type ReactNode } from "react";

import Link from "@/components/ui/Link";
import { cn } from "@/lib/utils";

type SectionProps = {
  title: string;
  // A short fact beside the title, such as a season.
  aside?: ReactNode;
  link?: { href: string; label: string };
  className?: string;
  children: ReactNode;
};

export default function Section({ title, aside, link, className, children }: SectionProps) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={cn("min-w-0", className)}>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h2 id={id} className="text-xl font-bold">
            {title}
          </h2>
          {aside ? <span className="text-sm text-muted">{aside}</span> : null}
        </div>
        {link ? (
          <Link href={link.href} className="link text-sm font-semibold">
            {link.label}
          </Link>
        ) : null}
      </div>
      {children}
    </section>
  );
}

// One line in place of content that is not there.
export function Note({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cn("panel px-4 py-3 text-sm text-muted", className)}>{children}</p>;
}
