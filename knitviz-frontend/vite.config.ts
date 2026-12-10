import { fileURLToPath, URL } from "node:url";

import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import vueDevTools from "vite-plugin-vue-devtools";
import tailwindcss from "@tailwindcss/vite";

// https://vite.dev/config/
export default defineConfig({
  // Share the repository-root `.env` across frontend and backend.
  // Keep `envPrefix` strictly `"VITE_"` so backend secrets are never bundled into the browser.
  envDir: fileURLToPath(new URL("..", import.meta.url)),
  envPrefix: "VITE_",
  plugins: [
    vue(),
    tailwindcss(),
    vueDevTools({
      launchEditor: "code",
    }),
  ],
  build: {
    sourcemap: true,
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
});
