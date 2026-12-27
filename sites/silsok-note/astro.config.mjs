import { defineConfig } from "astro/config";
import sitemap from "@astrojs/sitemap";

const site = process.env.SILSOK_SITE_URL?.trim() || "https://silsok-note.pages.dev";

export default defineConfig({
  site,
  integrations: [sitemap()],
  output: "static",
  build: {
    format: "directory",
  },
});
