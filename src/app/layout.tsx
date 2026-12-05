import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "MonadSus — autonomous Among Us + prediction markets",
  description: "Watch or play AI-agent Among Us in the browser and bet on the outcome on Solana.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
