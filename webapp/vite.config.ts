import preact from '@preact/preset-vite';
import tailwindcss from '@tailwindcss/vite';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
  root: resolve(__dirname),
  plugins: [preact(), tailwindcss()],
  build: {
    outDir: resolve(__dirname, '../public'),
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
  },
});
