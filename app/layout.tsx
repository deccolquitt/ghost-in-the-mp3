import type { Metadata } from "next";
import "./y7.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "Ghost in the MP3",
  description:
    "Encode audio to MP3 in your browser, difference it against the original in the frequency domain, and listen to what the codec threw away. After Ryan Maguire, ICMC 2014.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
