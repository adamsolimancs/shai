import NotFoundMessage from "@/components/ui/NotFoundMessage";

export default function PlayerNotFound() {
  return (
    <NotFoundMessage title="We couldn’t find that player" links={[{ href: "/players", label: "See league leaders" }]}>
      Check the spelling, or open Search, start typing the name and pick it from the list.
    </NotFoundMessage>
  );
}
