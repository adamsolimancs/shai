import Link from "next/link";

import ThemeToggle from "@/components/ThemeToggle";
import AccountMenu from "@/components/site/AccountMenu";
import Logo from "@/components/site/Logo";
import SearchDialog from "@/components/site/SearchDialog";
import SiteNav from "@/components/site/SiteNav";
import { assistantEnabled } from "@/lib/assistant/config";

export default function SiteHeader() {
  return (
    <header className="z-30 border-b border-line bg-paper md:sticky md:top-0">
      <a href="#content" className="button button-primary sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-3 focus:z-40 focus:px-4">
        Skip to content
      </a>
      {/* Five section names do not fit beside the controls on a phone, so they get their own row. */}
      <div className="shell flex flex-wrap items-center gap-x-1 pt-2 md:h-16 md:flex-nowrap md:pt-0">
        <Link href="/" aria-label="ShAI home" className="flex h-11 shrink-0 items-center gap-2 md:mr-3 lg:mr-8">
          <Logo className="size-8" />
          <span className="text-xl font-semibold tracking-tight">ShAI</span>
        </Link>
        <SiteNav className="order-last w-full md:order-none md:w-auto" />
        {/* Takes what is left of the row and no more, so a long name is cut short instead of wrapping. */}
        <div className="flex min-w-0 flex-1 items-center justify-end gap-x-1 pl-2">
          <SearchDialog assistant={assistantEnabled()} />
          <ThemeToggle />
          <AccountMenu />
        </div>
      </div>
    </header>
  );
}
