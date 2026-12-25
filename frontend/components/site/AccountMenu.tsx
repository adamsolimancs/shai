"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

const ACCOUNT_PATHS = ["/signin", "/signup", "/logout", "/profile"];

// The session is read in the browser, never while rendering. That keeps one visitor's
// name out of shared pages and lets them be cached.
export default function AccountMenu() {
  const onAccountPage = ACCOUNT_PATHS.includes(usePathname() ?? "/");
  const [name, setName] = useState<string | null>(null);

  // Runs again when entering or leaving an account page, where the session can change.
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/auth/session", { signal: controller.signal, cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((session: { user?: { name?: string | null; email?: string | null } } | null) => {
        const user = session?.user;
        setName(user ? user.name?.trim().split(/\s+/)[0] || user.email?.split("@")[0] || "Account" : null);
      })
      .catch(() => {
        // Offline or aborted: the sign-in link still works.
      });
    return () => controller.abort();
  }, [onAccountPage]);

  return (
    <Link href={name ? "/profile" : "/signin"} className="button ml-1 min-w-20 max-w-32 shrink-0 max-sm:px-3 md:ml-2">
      <span className="truncate">{name ?? "Sign in"}</span>
    </Link>
  );
}
