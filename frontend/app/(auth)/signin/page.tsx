import type { Metadata } from "next";

import { auth } from "@/auth";
import GoogleButton from "@/components/account/GoogleButton";
import SignedInNotice from "@/components/account/SignedInNotice";
import Link from "@/components/ui/Link";

export const metadata: Metadata = { title: "Sign in" };

export default async function SignInPage() {
  const user = (await auth())?.user;
  return (
    <>
      <div>
        <h1 className="text-2xl font-extrabold">Sign in</h1>
        {user ? null : <p className="mt-2 text-muted">You can use all of ShAI without an account. Signing in lets you set a display name and username.</p>}
      </div>
      {user ? (
        <SignedInNotice who={user.email ?? user.name ?? "your account"} />
      ) : (
        <>
          <GoogleButton label="Continue with Google" />
          <p className="text-sm text-muted">
            New here? <Link href="/signup" className="link">Create an account</Link>
          </p>
        </>
      )}
    </>
  );
}
