import type { Metadata, Viewport } from "next";
import { connection } from "next/server";

import Chat from "@/components/ask/Chat";
import NotFoundMessage from "@/components/ui/NotFoundMessage";
import { assistantEnabled } from "@/lib/assistant/config";
import { PLACES } from "@/lib/searchIntent";

export const metadata: Metadata = {
  title: "Ask a question",
  description: "Ask about NBA stats, scores, news, history or how basketball works.",
  // A chat belongs to one visitor, and a crawler that followed its links would spend questions.
  robots: { index: false, follow: false },
};

// The question box stays above a phone's keyboard instead of going under it.
export const viewport: Viewport = { interactiveWidget: "resizes-content" };

// Nothing here asks the model. The browser does, once it has seen that this is a new question.
export default async function AskPage() {
  await connection();
  if (assistantEnabled()) return <Chat />;
  return (
    <NotFoundMessage title="Questions are turned off right now" links={Object.values(PLACES)}>
      ShAI can’t answer questions at the moment. Everything else works: search for any player or team, or start from one of these pages.
    </NotFoundMessage>
  );
}
