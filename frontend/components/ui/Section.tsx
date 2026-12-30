import { useId, type ReactNode } from "react";

import Link from "@/components/ui/Link";
import { cn } from "@/lib/utils";

type SectionProps = {
  title: ReactNode;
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
      <div className="mb-4 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 id={id}>{title}</h2>
        {/* A whole sentence gets its own line on a phone, below the title and the link. */}
        {aside ? <div className="text-sm text-muted max-sm:has-[p]:order-last max-sm:has-[p]:basis-full">{aside}</div> : null}
        {link ? (
          <Link href={link.href} className="link tap ml-auto text-sm">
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
  return <p className={cn("panel px-4 py-3.5 text-sm text-muted", className)}>{children}</p>;
}
