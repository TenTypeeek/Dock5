import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Fixed file names: the web server embeds these files, and `ui/dist` is committed
// so that installing on a server needs no Node.
export default defineConfig({
  root: 'ui',
  base: './',
  plugins: [react()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    modulePreload: false,
    rollupOptions: { output: { entryFileNames: 'app.js', assetFileNames: 'app[extname]' } },
  },
});
