import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import { defineConfig } from "vite";
import tsConfigPaths from "vite-tsconfig-paths";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import { pdfjsFilesPlugin } from "./vite-pdfjs-files";

export default defineConfig({
  server: {
    host: "127.0.0.1",
    port: Number(process.env.PORT ?? 3001),
    strictPort: true,
  },
  // Source maps for the Worker bundle only: "hidden" leaves no
  // sourceMappingURL and keeps maps out of the public assets. The deploy
  // uploads them so Workers logs and Issues point at source lines.
  environments: {
    ssr: { build: { sourcemap: "hidden" } },
  },
  plugins: [
    // Before the Cloudflare plugin, which answers everything else in dev.
    pdfjsFilesPlugin(),
    // Reads wrangler.jsonc, or the copy's own config named in SITEFLYTE_CONFIG (see
    // scripts/deploy-copy.mjs). Local dev uses local stand-ins for D1 and R2, never the real ones.
    cloudflare({
      viteEnvironment: { name: "ssr" },
      remoteBindings: false,
      configPath: process.env.SITEFLYTE_CONFIG || undefined,
    }),
    tsConfigPaths(),
    tanstackStart(),
    viteReact(),
    tailwindcss(),
  ],
});
