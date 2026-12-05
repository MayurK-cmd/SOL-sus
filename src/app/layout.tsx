import type { Metadata } from "next";
import { Space_Grotesk } from "next/font/google";
import "./globals.css";

const grotesk = Space_Grotesk({ subsets: ["latin"], weight: ["400", "500", "600", "700"], variable: "--font-grotesk", display: "swap" });

export const metadata: Metadata = {
  title: "SolSus — autonomous Among Us + prediction markets",
  description: "Watch or play AI-agent Among Us in the browser and bet on the outcome on Solana.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className={grotesk.variable}>{children}</body>
    </html>
  );
}
