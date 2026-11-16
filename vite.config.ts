import { defineConfig } from "vite";
import vinext from "vinext";
import { nitro } from "nitro/vite";
// vinext clones Response objects; srvx FastResponse loses inherited status
// during those clones. Keep native responses so 401/403/503 survive transport.
export default defineConfig({ plugins: [vinext(), nitro({ features: { fastResponse: false } })] });
