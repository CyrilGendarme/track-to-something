// Bundles the main process (TypeScript + @tts/core + the popuri-kit splash helper) into dist/main.cjs,
// so the packaged app needs no node_modules at runtime.
import { build } from "esbuild";

const common = { bundle: true, platform: "node", target: "node22", format: "cjs", external: ["electron", "electron-spout", "node-syphon"], sourcemap: false, logLevel: "info" };
await build({ ...common, entryPoints: ["src/main.ts"], outfile: "dist/main.cjs", loader: { ".ttf": "file" } });
await build({ ...common, entryPoints: ["src/preload.ts"], outfile: "dist/preload.cjs" });
