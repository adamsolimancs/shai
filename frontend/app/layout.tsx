import type { Metadata, Viewport } from "next";
import { Hanken_Grotesk } from "next/font/google";

import "./globals.css";
import SiteFooter from "@/components/site/SiteFooter";
import SiteHeader from "@/components/site/SiteHeader";
import ThemeScript from "@/components/site/ThemeScript";

export const metadata: Metadata = {
  metadataBase: new URL("https://shaistats.vercel.app"),
  title: {
    default: "ShAI – NBA Scores, Stats, and Player Insights",
    template: "%s · ShAI",
  },
  description: "Explore NBA scores, player and team profiles, standings, and advanced stats.",
  keywords: ["NBA stats", "basketball analytics", "ShAI", "NBA scores", "NBA data"],
  authors: [{ name: "ShAI Team" }],
  creator: "ShAI",
  publisher: "ShAI",
  openGraph: {
    title: "ShAI – NBA Scores, Stats, and Player Insights",
    description: "Explore NBA scores, player and team profiles, standings, and advanced stats.",
    siteName: "ShAI",
    images: [
      {
        url: "/shai-logo.png",
        width: 1200,
        height: 630,
        alt: "ShAI dashboard preview",
      },
    ],
    locale: "en_US",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    site: "@ShAIStats",
    creator: "@ShAIStats",
    title: "ShAI – NBA Scores, Stats, and Player Insights",
    description: "Explore NBA scores, player and team profiles, standings, and advanced stats.",
    images: ["/shai-logo.png"],
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-image-preview": "large",
      "max-snippet": -1,
      "max-video-preview": -1,
    },
  },
  other: {
    "google-adsense-account": "ca-pub-2936132092849787",
  },
};

const hanken = Hanken_Grotesk({
  subsets: ["latin", "latin-ext"],
  variable: "--font-hanken",
  display: "swap",
});

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#0b1424" },
  ],
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    // ThemeScript sets the theme class before React loads, hence suppressHydrationWarning.
    <html lang="en" className={hanken.variable} suppressHydrationWarning>
      <body>
        <ThemeScript />
        <SiteHeader />
        {/* As wide as the page, so that a drawing can reach both edges and no further. */}
        <main id="content" tabIndex={-1} className="flex-1 overflow-x-clip outline-none">
          <div className="shell pb-20 pt-6 md:pt-10">{children}</div>
        </main>
        <SiteFooter />
      </body>
    </html>
  );
}
