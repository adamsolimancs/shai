import Link from "@/components/ui/Link";

export default function SignedInNotice({ who }: { who: string }) {
  return (
    <div className="space-y-5">
      <p>
        You’re signed in as <span className="font-semibold break-words">{who}</span>.
      </p>
      <p className="flex flex-wrap gap-3">
        <Link href="/" className="button button-primary">Go to the home page</Link>
        <Link href="/logout" className="button">Sign out</Link>
      </p>
    </div>
  );
}
