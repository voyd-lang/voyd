import { defineConfig } from "vite";

// Missing story paths should return 404 instead of the home page.
export default defineConfig({ appType: "mpa" });
