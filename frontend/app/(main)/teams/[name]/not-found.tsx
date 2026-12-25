import NotFoundMessage from "@/components/ui/NotFoundMessage";

export default function TeamNotFound() {
  return (
    <NotFoundMessage title="We couldn’t find that team" links={[{ href: "/teams", label: "See all teams" }]}>
      Check the spelling in the address, or pick one of the 30 teams from the standings.
    </NotFoundMessage>
  );
}
