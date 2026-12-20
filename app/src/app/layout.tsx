import type { Metadata, Viewport } from "next";
import { WalletProvider } from "@/lib/wallet";
import "./globals.css";

export const viewport: Viewport = {
  themeColor: "#0f1a30",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

const SITE_DESCRIPTION =
  "Rip a pack of trade cards, play them against the live SOL, BTC or ETH price, and the best hand takes the pot. Duel one player or take on a table of six. Fair deals from MagicBlock VRF, sealed hands on MagicBlock's private rollup, stakes on Solana Devnet.";

// Absolute base for link-preview images. Vercel sets VERCEL_PROJECT_PRODUCTION_URL.
const SITE_URL =
  process.env.NEXT_PUBLIC_SITE_URL ||
  (process.env.VERCEL_PROJECT_PRODUCTION_URL
    ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
    : "http://localhost:3000");

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: "Dealt: rip a pack of trades, play the market",
    template: "%s | Dealt",
  },
  description: SITE_DESCRIPTION,
  openGraph: {
    title: "Dealt: rip a pack of trades, play the market",
    description: SITE_DESCRIPTION,
    siteName: "Dealt",
    type: "website",
  },
  twitter: { card: "summary_large_image" },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link
          rel="preconnect"
          href="https://fonts.gstatic.com"
          crossOrigin="anonymous"
        />
        <link
          href="https://fonts.googleapis.com/css2?family=Archivo:wght@400;500;600;700&family=Big+Shoulders+Display:wght@700;800;900&family=JetBrains+Mono:wght@500&display=swap"
          rel="stylesheet"
        />
      </head>
      <body>
        <WalletProvider>{children}</WalletProvider>
      </body>
    </html>
  );
}
