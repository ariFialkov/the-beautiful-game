import { defineConfig } from 'vite';
import { fileURLToPath, URL } from 'node:url';

const at = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  // Relative paths by default, so the build works from whatever folder it's uploaded to (the platform serves each game
  // from its own subfolder: paths from the site root would point at nothing there and leave a blank page).
  base: process.env.BASE_PATH ?? './',
  resolve: {
    alias: { '@shared': at('./shared') },
  },
  define: {
    // Where the asset catalog's "view source" links point: the commit being built on CI, else the working branch.
    __SOURCE_REPO__: JSON.stringify(process.env.GITHUB_REPOSITORY ?? 'ariFialkov/the-beautiful-game'),
    __SOURCE_REF__: JSON.stringify(process.env.GITHUB_SHA ?? 'claude/focused-wright-o3ucti'),
  },
  server: {
    port: 5173,
    host: true,
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 1500,
    // Two pages: the game, and the asset catalog at /asset-catalog/.
    rollupOptions: { input: { main: at('./index.html'), catalog: at('./asset-catalog/index.html') } },
  },
});
