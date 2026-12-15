import react from "@vitejs/plugin-react-swc";
import { defineConfig } from "vite";

// Cross-origin isolation (COOP/COEP) enables SharedArrayBuffer: the AudioWorklet, the
// analysis Worker and the render loop then share memory instead of posting messages.
// The production host must send the same two headers (see README); without them the app
// falls back to postMessage automatically.
const isolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

export default defineConfig({
  // Relative paths so the Electron app can load the build from disk.
  base: "./",
  plugins: [react()],
  resolve: {
    // @popuri/kit is linked from outside the monorepo: make sure it uses our single React/Mantine.
    dedupe: ["react", "react-dom", "@mantine/core", "@mantine/hooks"],
  },
  worker: { format: "es" },
  server: { host: "127.0.0.1", port: 47371, strictPort: true, headers: isolation },
  preview: { host: "127.0.0.1", port: 47372, strictPort: true, headers: isolation },
  build: { target: "es2022", sourcemap: false, chunkSizeWarningLimit: 900 },
});
