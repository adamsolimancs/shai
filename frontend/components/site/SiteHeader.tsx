import Link from "next/link";

import SearchCombobox from "@/components/SearchCombobox";
import ThemeToggle from "@/components/ThemeToggle";
import AccountMenu from "@/components/site/AccountMenu";
import Logo from "@/components/site/Logo";
import SiteNav from "@/components/site/SiteNav";

export default function SiteHeader() {
  return (
    <header className="z-30 border-b border-line bg-surface md:sticky md:top-0">
      <a href="#content" className="button button-primary sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-3 focus:z-40 focus:px-4">
        Skip to content
      </a>
      <div className="shell flex flex-wrap items-center gap-x-3 pt-3 md:h-16 md:flex-nowrap md:gap-x-5 md:pt-0">
        <Link href="/" aria-label="ShAI home" className="flex shrink-0 items-center gap-2">
          <Logo className="size-9" />
          <span className="text-xl font-extrabold tracking-tight [font-stretch:118%] max-sm:hidden">ShAI</span>
        </Link>
        <SiteNav className="order-last -ml-3 flex-1 md:order-none md:ml-0 md:flex-none" />
        <SearchCombobox className="min-w-0 flex-1 md:ml-auto md:max-w-80" />
        <ThemeToggle className="order-last -mr-2 md:order-none md:mr-0" />
        <AccountMenu />
      </div>
    </header>
  );
}
