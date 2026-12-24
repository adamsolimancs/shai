import type { Metadata, Viewport } from "next";
import { Archivo } from "next/font/google";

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

const archivo = Archivo({
  subsets: ["latin", "latin-ext"],
  axes: ["wdth"],
  variable: "--font-archivo",
  display: "swap",
});

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fffaf0" },
    { media: "(prefers-color-scheme: dark)", color: "#0d2147" },
  ],
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    // ThemeScript sets the theme class before React loads, hence suppressHydrationWarning.
    <html lang="en" className={archivo.variable} suppressHydrationWarning>
      <body>
        <ThemeScript />
        <SiteHeader />
        <main id="content" tabIndex={-1} className="shell flex-1 pb-16 pt-6 outline-none md:pt-8">
          {children}
        </main>
        <SiteFooter />
      </body>
    </html>
  );
}
