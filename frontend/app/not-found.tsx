import NotFoundMessage from "@/components/ui/NotFoundMessage";

export const metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <NotFoundMessage title="There’s nothing at this address" links={[{ href: "/", label: "Go to the home page" }, { href: "/scores", label: "See scores" }]}>
      Check the link for a typo, or use the search box to find a player or team.
    </NotFoundMessage>
  );
}
