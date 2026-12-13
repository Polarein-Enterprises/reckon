import type { Metadata, Viewport } from "next";
import { Providers } from "@/components/app/Providers";
import { fontVariables } from "./fonts";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Reckon", template: "%s · Reckon" },
  description: "Project progress and forecasts you can check, as of now.",
  applicationName: "Reckon",
};

/** One theme: black (DESIGN.md §0). */
export const viewport: Viewport = {
  themeColor: "#000000",
  colorScheme: "dark",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={fontVariables} style={{ colorScheme: "dark" }}>
      <body className="min-h-dvh bg-canvas text-ink antialiased"><Providers>{children}</Providers></body>
    </html>
  );
}
