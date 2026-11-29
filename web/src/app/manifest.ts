import type { MetadataRoute } from "next";
import { SITE_NAME } from "@/lib/site";

// Quadfile is a website, not an installed app, so display is "browser". Theme and background are
// the page ground (paper); forest would turn the mobile browser bar green.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: SITE_NAME,
    short_name: SITE_NAME,
    start_url: "/",
    display: "browser",
    theme_color: "#f1ece1",
    background_color: "#f1ece1",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}
