import NotFoundMessage from "@/components/ui/NotFoundMessage";

export default function BoxScoreNotFound() {
  return (
    <NotFoundMessage title="We don’t have this game" links={[{ href: "/scores", label: "See scores" }]}>
      The link may be wrong, or the game may not have been played yet. Box scores are added the morning after.
    </NotFoundMessage>
  );
}
