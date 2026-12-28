import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, ".", ["VITE_", "CITEGRID_DEV_"]);
  const kind = env.VITE_DEMO_MODE === "true" ? "demo" : "local";
  return {
    plugins: [
      react(),
      tailwindcss(),
      {
        name: "citegrid-build-kind",
        apply: "build",
        transformIndexHtml(html) {
          return html.replace("<html ", `<html data-citegrid="${kind}" `);
        },
      },
    ],
    server: {
      port: 5173,
      proxy: {
        "/api": { target: env.CITEGRID_DEV_API || "http://127.0.0.1:8765", changeOrigin: false },
      },
    },
    build: {
      outDir: "dist",
      chunkSizeWarningLimit: 1500,
    },
  };
});
