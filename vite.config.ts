import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Tailwind v4: the CSS is compiled by the @tailwindcss/vite plugin —
// without it, `@import "tailwindcss"` in client/src/theme.css is never
// compiled, so the built CSS has no utility classes (flex, grid,
// fixed, inset-0, z-50, …) and the layout collapses to stacked blocks
// with the DetailSheet rendering at the bottom of the page instead of
// as a floating bottom sheet.

// Frontend: Cloudflare Pages serves client/dist.
// VITE_API_URL points at the deployed Worker (see .env.example).
// In local dev, /api is proxied to `wrangler dev` on :8787 so the
// dashboard works end-to-end with one command each for frontend
// and worker.
export default defineConfig({
  root: "client",
  plugins: [react(), tailwindcss()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    // Older iPhone Safari must parse the bundle — no blank page.
    target: ["es2020", "safari15"],
    cssTarget: "safari15",
  },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://localhost:8787",
        changeOrigin: true,
      },
    },
  },
  preview: {
    port: 4173,
  },
});
