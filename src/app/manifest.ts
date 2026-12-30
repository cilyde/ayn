import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Ayn (أَيْنَ)",
    short_name: "Ayn",
    description: "Ayn (أَيْنَ) means where in Arabic — know where you are as you recite the Quran.",
    start_url: "/",
    display: "standalone",
    background_color: "#f8f4e8",
    theme_color: "#073d2e",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
