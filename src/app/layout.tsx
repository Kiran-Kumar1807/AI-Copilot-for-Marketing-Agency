import type { Metadata } from "next";
import "./globals.css";
import { WakeupBanner } from "@/components/WakeupBanner";

export const metadata: Metadata = {
  title: "Agency SEO & Marketing Copilot",
  description:
    "Client-isolated AI copilot for marketing agencies and SEO teams.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">
        <WakeupBanner />
        {children}
      </body>
    </html>
  );
}
