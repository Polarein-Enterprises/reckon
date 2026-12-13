import type { MetadataRoute } from "next";

/** One theme: black. Splash and browser chrome are the canvas, #000. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Reckon",
    short_name: "Reckon",
    description: "Project progress and forecasts you can check, as of now.",
    id: "/",
    start_url: "/projects",
    scope: "/",
    display: "standalone",
    background_color: "#000000",
    theme_color: "#000000",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
