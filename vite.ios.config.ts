import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'ios',
  base: './',
  plugins: [
    react(),
    {
      name: 'wave-bundled-script',
      transformIndexHtml: {
        order: 'post',
        handler(html) {
          // A single classic script needs no module fetch on the WKWebView custom scheme.
          return html
            .replace(/<script type="module" crossorigin src=/, '<script defer src=')
            .replace(/<link rel="stylesheet" crossorigin href=/g, '<link rel="stylesheet" href=');
        }
      }
    }
  ],
  build: {
    outDir: '../dist/ios',
    emptyOutDir: true,
    modulePreload: false,
    cssCodeSplit: false,
    rolldownOptions: { output: { format: 'iife' } }
  }
});
