// Explicit build setup (replaces the Lovable preset). Nitro builds the Node server; set NITRO_PRESET to target something else.
import { defineConfig, loadEnv } from "vite";
import tailwindcss from "@tailwindcss/vite";
import tsConfigPaths from "vite-tsconfig-paths";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import { nitro } from "nitro/vite";
import viteReact from "@vitejs/plugin-react";

export default defineConfig(({ command, mode }) => ({
  plugins: [
    tailwindcss(),
    tsConfigPaths({ projects: ["./tsconfig.json"] }),
    // Server-only code never reaches the browser bundle.
    tanstackStart({ server: { entry: "server" }, importProtection: { behavior: "error", client: { files: ["**/server/**"], specifiers: ["server-only"] } } }),
    ...(command === "build" ? [nitro({ defaultPreset: "node-server" })] : []),
    viteReact(),
  ],
  define: Object.fromEntries(Object.entries(loadEnv(mode, process.cwd(), "VITE_")).map(([k, v]) => [`import.meta.env.${k}`, JSON.stringify(v)])),
  css: { transformer: "lightningcss" },
  resolve: {
    alias: { "@": `${process.cwd()}/src` },
    dedupe: ["react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime", "@tanstack/react-query", "@tanstack/query-core"],
  },
}));
