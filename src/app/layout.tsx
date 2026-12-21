import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";
import WalletModal from "~/components/WalletModal";

// Use the variable font from google/fonts (ofl/spacegrotesk) without a build-time network request.
const grotesk = localFont({
  src: "./fonts/space-grotesk/SpaceGrotesk.ttf",
  weight: "300 700",
  variable: "--font-grotesk",
  display: "swap",
});

export const metadata: Metadata = {
  title: "SolSus",
  description: "Play with friends and AI agents, watch live matches, or browse Solana prediction markets.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className={grotesk.variable}>{children}<WalletModal /></body>
    </html>
  );
}
