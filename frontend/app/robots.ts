import type { MetadataRoute } from "next";

const SITE_URL = "https://shaistats.vercel.app";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      // A link such as /ask?q=… asks its question when it is opened, which costs one of the day's.
      disallow: ["/api/", "/ask?"],
    },
    sitemap: `${SITE_URL}/sitemap.xml`,
    host: SITE_URL,
  };
}
