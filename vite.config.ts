import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Frontend: Cloudflare Pages serves client/dist.
// VITE_API_URL points at the deployed Worker (see .env.example).
// In local dev, /api is proxied to `wrangler dev` on :8787 so the
// dashboard works end-to-end with one command each for frontend
// and worker.
export default defineConfig({
  root: "client",
  plugins: [react()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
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
