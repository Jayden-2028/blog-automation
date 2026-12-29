import { defineConfig } from "astro/config";
import sitemap from "@astrojs/sitemap";

const site = process.env.SILSOK_SITE_URL?.trim() || "https://silsokmoney.com";

export default defineConfig({
  site,
  integrations: [sitemap()],
  output: "static",
  build: {
    format: "directory",
  },
});
