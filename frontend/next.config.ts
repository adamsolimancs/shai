import type { NextConfig } from "next";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dirname = path.dirname(fileURLToPath(import.meta.url));

const nextConfig: NextConfig = {
  devIndicators: process.env.NEXT_DIST_DIR ? false : undefined,
  distDir: process.env.NEXT_DIST_DIR || ".next",
  turbopack: {
    root: dirname,
  },
  async headers() {
    return [
      {
        // No other site may show these pages in a frame, where it could trick people into pressing things.
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
        ],
      },
      {
        source: "/api/:path*",
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
      },
    ];
  },
};

export default nextConfig;
