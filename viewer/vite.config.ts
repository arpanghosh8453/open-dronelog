import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'path';
import { readFileSync } from 'fs';

const repoRoot = resolve(__dirname, '..');
const upstreamApi = resolve(repoRoot, 'src/lib/api.ts');
const viewerApi = resolve(__dirname, 'api.ts');
const pkg = JSON.parse(readFileSync(resolve(repoRoot, 'package.json'), 'utf-8'));

// Catches both '@/lib/api' and relative './api' imports.
function viewerApiPlugin(): Plugin {
  return {
    name: 'viewer-api',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (importer === viewerApi) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      return resolved?.id === upstreamApi ? viewerApi : null;
    },
  };
}

export default defineConfig({
  root: __dirname,
  publicDir: resolve(repoRoot, 'public'),
  plugins: [viewerApiPlugin(), react()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    'import.meta.env.VITE_BACKEND': JSON.stringify('web'),
  },
  resolve: {
    alias: { '@': resolve(repoRoot, 'src') },
  },
  server: {
    proxy: { '/api': 'http://localhost:8080' },
  },
  build: {
    outDir: resolve(__dirname, 'dist'),
    emptyOutDir: true,
    target: 'es2022',
    chunkSizeWarningLimit: 1000,
  },
});
