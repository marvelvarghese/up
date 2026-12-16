import { defineConfig } from "vite";

// Bot Studio (up-bots BT-5): a single-page app, built to dist/ and served as
// Workers static assets by worker/index.ts. JSX with React's automatic runtime.
export default defineConfig({
  esbuild: { jsx: "automatic" },
  build: { outDir: "dist", emptyOutDir: true, sourcemap: false },
  server: { port: 5174 },
});
