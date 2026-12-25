import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { auth } from "@/auth";
import ProfileForm from "@/components/account/ProfileForm";
import Link from "@/components/ui/Link";

export const metadata: Metadata = {
  title: "Your profile",
  robots: { index: false, follow: false, nocache: true },
};

export default async function ProfilePage() {
  const user = (await auth())?.user;
  if (!user) redirect("/signin");
  const name = user.name?.trim() || user.email?.split("@")[0] || "";
  return (
    <div className="max-w-xl space-y-6">
      <h1 className="text-3xl font-extrabold">Your profile</h1>
      <ProfileForm email={user.email ?? null} initialName={name} initialUsername={user.username ?? ""} fromGoogle={user.provider === "google"} />
      <p>
        <Link href="/logout" className="link text-sm">Sign out</Link>
      </p>
    </div>
  );
}
