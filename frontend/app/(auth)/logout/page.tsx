import type { Metadata } from "next";

import { auth, signOut } from "@/auth";
import Link from "@/components/ui/Link";

export const metadata: Metadata = { title: "Sign out" };

async function endSession() {
  "use server";
  await signOut({ redirectTo: "/" });
}

export default async function LogoutPage() {
  const user = (await auth())?.user;
  if (!user) {
    return (
      <>
        <h1 className="text-2xl font-extrabold">You’re signed out</h1>
        <p className="flex flex-wrap gap-3">
          <Link href="/" className="button button-primary">Go to the home page</Link>
          <Link href="/signin" className="button">Sign in</Link>
        </p>
      </>
    );
  }
  return (
    <>
      <div>
        <h1 className="text-2xl font-extrabold">Sign out of ShAI?</h1>
        <p className="mt-2 text-muted">
          You’re signed in as <span className="font-semibold break-words text-ink">{user.email ?? user.name}</span>. This signs you out on this device.
        </p>
      </div>
      <form action={endSession} className="flex flex-wrap gap-3">
        <button type="submit" className="button button-primary">Sign out</button>
        <Link href="/" className="button">Stay signed in</Link>
      </form>
    </>
  );
}
