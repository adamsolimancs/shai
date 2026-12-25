"use client";

import { useEffect } from "react";

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <div className="max-w-prose py-8 sm:py-14" role="alert">
      <h1 className="text-3xl font-extrabold">This page didn’t load</h1>
      <p className="mt-3 text-muted">Something went wrong on our side. Trying again usually works.</p>
      <button type="button" className="button button-primary mt-6" onClick={reset}>Try again</button>
    </div>
  );
}
