import type { Metadata } from "next";
import localFont from "next/font/local";
import { DashboardClientProvider } from "@/lib/dashboardContext";
import "./globals.css";

const dmSans = localFont({
  src: "./fonts/dm-sans-latin.woff2",
  weight: "100 1000",
  style: "normal",
  display: "swap",
  variable: "--font-dm-sans",
});

export const metadata: Metadata = {
  title: "DataFest",
  description: "Privacy-first revenue attribution and web analytics",
};

const themePreloadScript = `(function(){try{var t=localStorage.getItem("datafest.theme");document.documentElement.dataset.theme=t==="light"||t==="dark"||t==="system"?t:"dark";}catch(e){document.documentElement.dataset.theme="dark";}})();`;

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={dmSans.variable} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themePreloadScript }} />
      </head>
      <body>
        <DashboardClientProvider>{children}</DashboardClientProvider>
      </body>
    </html>
  );
}
