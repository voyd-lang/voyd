import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { vxSsr } from "@voyd-lang/sdk/vx-ssr";

export default defineConfig({
  plugins: [vxSsr(), tailwindcss()],
  server: { host: "127.0.0.1", port: 5173 },
  preview: { host: "127.0.0.1", port: 4173 },
});
