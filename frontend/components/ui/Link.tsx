import NextLink from "next/link";
import type { ComponentProps } from "react";

// Next loads every link on screen ahead of time. A page of leaders links to 50 players at
// six backend requests each, which would spend a visitor's whole rate limit on pages they
// never open. Only the main navigation, whose pages are shared and cached, uses next/link.
export default function Link(props: ComponentProps<typeof NextLink>) {
  return <NextLink prefetch={false} {...props} />;
}
