"use client";

import { useSyncExternalStore } from "react";

import { LEAGUE_TIME_ZONE } from "@/lib/dates";

const never = () => () => {};

// Text that depends on where the visitor is: New York's in the page the server sends, their
// own once it loads. Reading it as an external store makes React replace the server's text
// without a mismatch. `write` gets no time zone in the browser, which then uses its own.
export const useVisitorsZone = (write: (timeZone?: string) => string) =>
  useSyncExternalStore(never, () => write(), () => write(LEAGUE_TIME_ZONE));
