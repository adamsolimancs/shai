import { hasGoogleOAuthConfigured, signIn } from "@/auth";

async function continueWithGoogle() {
  "use server";
  await signIn("google", { redirectTo: "/" });
}

export default function GoogleButton({ label }: { label: string }) {
  return (
    <form action={continueWithGoogle}>
      <button type="submit" className="button min-h-12 w-full gap-3 text-base" disabled={!hasGoogleOAuthConfigured}>
        <svg className="size-5" viewBox="0 0 24 24" aria-hidden="true">
          <path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.4h6.5a5.5 5.5 0 0 1-2.4 3.6v3h3.9c2.2-2.1 3.5-5.1 3.5-8.7Z" />
          <path fill="#34A853" d="M12 24c3.2 0 6-1.1 8-2.9l-3.9-3a7.2 7.2 0 0 1-10.8-3.8h-4v3.1A12 12 0 0 0 12 24Z" />
          <path fill="#FBBC05" d="M5.3 14.3a7.2 7.2 0 0 1 0-4.6V6.6h-4a12 12 0 0 0 0 10.8l4-3.1Z" />
          <path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4A12 12 0 0 0 1.3 6.6l4 3.1A7.2 7.2 0 0 1 12 4.8Z" />
        </svg>
        {label}
      </button>
      {hasGoogleOAuthConfigured ? null : (
        <p className="mt-3 text-sm text-muted" role="status">
          {process.env.NODE_ENV === "production"
            ? "Sign-in isn’t available right now."
            : "Sign-in is off until GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set in .env.local."}
        </p>
      )}
    </form>
  );
}
