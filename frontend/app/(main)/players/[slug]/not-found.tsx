import NotFoundMessage from "@/components/ui/NotFoundMessage";

export default function PlayerNotFound() {
  return (
    <NotFoundMessage title="We couldn’t find that player" links={[{ href: "/players", label: "See league leaders" }]}>
      Check the spelling, or start typing a name in the search box and pick from the list.
    </NotFoundMessage>
  );
}
