import { NextResponse, type NextRequest } from "next/server";

import { decodeSegment } from "@/lib/utils";

// Next answers 500 when it cannot decode the part of an address a page is named after, and
// no page gets to see it. Such an address leads nowhere, so show what any wrong address shows.
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  return decodeSegment(pathname) === null ? NextResponse.rewrite(new URL("/not-found", request.url)) : NextResponse.next();
}

// Only addresses with a percent sign can be broken. The rest skip this.
export const config = { matcher: ["/players/:name(.*%.*)", "/teams/:name(.*%.*)", "/boxscore/:id(.*%.*)"] };
