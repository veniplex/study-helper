import type { MetadataRoute } from "next"
import { getAppName } from "@/lib/settings"

// Reads the branding setting from the DB — never prerender at build time.
export const dynamic = "force-dynamic"

export default async function manifest(): Promise<MetadataRoute.Manifest> {
  const appName = await getAppName()
  return {
    name: appName,
    short_name: appName,
    description: "Open-source study companion: plan, learn and review with AI support.",
    start_url: "/",
    display: "standalone",
    // Bento Pop `bg` (light). A manifest has one value; the per-theme browser chrome
    // colour comes from the viewport export in the root layout.
    background_color: "#F6F3FF",
    theme_color: "#F6F3FF",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      {
        src: "/icons/icon-512-maskable.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  }
}
