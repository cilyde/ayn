import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import Script from "next/script";
import type { ReactNode } from "react";
import "@fontsource/alegreya/500.css";
import "@fontsource/alegreya/700.css";
import "@fontsource/gentium-book-plus/400.css";
import "@fontsource/gentium-book-plus/400-italic.css";
import "@fontsource/alegreya-sans/400.css";
import "@fontsource/alegreya-sans/500.css";
import "@fontsource/alegreya-sans/700.css";
import "@fontsource/amiri-quran/arabic-400.css";
import { LEGACY_KEYS, SETTINGS_KEY } from "@/lib/settings";
import "./globals.css";

const TITLE = "Ayn (أَيْنَ): know where you are in the Quran";
const DESCRIPTION =
  "Ayn (أَيْنَ) is the Arabic word for where. Recite from anywhere in the Quran, even mid-verse: Ayn recognises where you are by sound and follows you word by word in Arabic, transliteration and English. Your voice never leaves your device.";

export async function generateMetadata(): Promise<Metadata> {
  // Shared links need absolute image addresses, so use the address being served.
  const h = await headers();
  const host = (h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000").split(",")[0];
  const proto =
    h.get("x-forwarded-proto")?.split(",")[0] ?? (host.startsWith("localhost") ? "http" : "https");
  return {
    metadataBase: new URL(`${proto}://${host.trim()}`),
    title: { default: TITLE, template: "%s · Ayn" },
    description: DESCRIPTION,
    applicationName: "Ayn",
    appleWebApp: { capable: true, title: "Ayn", statusBarStyle: "default" },
    openGraph: { title: TITLE, description: DESCRIPTION, siteName: "Ayn", type: "website" },
    twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION },
  };
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#f8f4e8",
};

/** Applies the saved theme before the first paint, so night readers get no flash. */
const themeScript = `(function(){try{var ks=[${JSON.stringify(SETTINGS_KEY)}].concat(${JSON.stringify(LEGACY_KEYS)});var raw;for(var i=0;i<ks.length;i++){raw=localStorage.getItem(ks[i]);if(raw)break;}var s=JSON.parse(raw||"{}");var t=s.theme||"light";if(t==="auto")t=matchMedia("(prefers-color-scheme: dark)").matches?"night":"light";document.documentElement.dataset.theme=t}catch(e){}})()`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-theme="light" suppressHydrationWarning>
      <head />
      <body>
        <Script
          id="theme-script"
          strategy="beforeInteractive"
          dangerouslySetInnerHTML={{ __html: themeScript }}
        />
        {children}
      </body>
    </html>
  );
}
