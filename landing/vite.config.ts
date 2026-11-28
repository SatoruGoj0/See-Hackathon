// This preset already sets up TanStack Start, React, Tailwind, the @ path alias and the server build.
// Production builds run on Node: build with NITRO_PRESET=node-server (the Dockerfile does this).
import { defineConfig } from "@lovable.dev/vite-tanstack-config";

export default defineConfig({
  tanstackStart: {
    // Use src/server.ts as the server entry: it adds error logging and the error page.
    server: { entry: "server" },
  },
});
