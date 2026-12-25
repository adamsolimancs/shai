import type { Metadata } from "next";

import { auth } from "@/auth";
import GoogleButton from "@/components/account/GoogleButton";
import SignedInNotice from "@/components/account/SignedInNotice";
import Link from "@/components/ui/Link";

export const metadata: Metadata = { title: "Create an account" };

export default async function SignUpPage() {
  const user = (await auth())?.user;
  return (
    <>
      <div>
        <h1 className="text-2xl font-extrabold">Create an account</h1>
        {user ? null : <p className="mt-2 text-muted">ShAI uses your Google account, so there’s no new password to remember. You can pick a display name and username afterwards.</p>}
      </div>
      {user ? (
        <SignedInNotice who={user.email ?? user.name ?? "your account"} />
      ) : (
        <>
          <GoogleButton label="Sign up with Google" />
          <p className="text-sm text-muted">
            Already have an account? <Link href="/signin" className="link">Sign in</Link>
          </p>
        </>
      )}
    </>
  );
}
