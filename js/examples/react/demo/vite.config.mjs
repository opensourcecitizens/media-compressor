import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import commonjs from 'vite-plugin-commonjs';

const examplesDir = fileURLToPath(new URL('../..', import.meta.url));
const packageSrcDir = fileURLToPath(new URL('../../../src', import.meta.url));

export default defineConfig({
  // The components in ../ are CommonJS (require/module.exports) so they
  // also run under plain `node` for react:demo. Vite's dev server only
  // converts CJS inside node_modules; this plugin does it for them too.
  // `vite build` (Rolldown) handles CJS itself, so it's dev-only.
  plugins: [{ ...commonjs(), apply: 'serve' }],
  // Use this repo's js/src/browser/* rather than the npm-installed
  // media-compressor-js, so the demo always runs the local browser modules.
  // Only this demo is aliased; the rest of examples/ uses the npm package.
  resolve: {
    alias: ['mediaDetect', 'imageCompressor', 'videoCompressor'].map((name) => ({
      find: new RegExp(`^media-compressor/browser/${name}$`),
      replacement: `${packageSrcDir}/browser/${name}.js`,
    })),
  },
  // VITE_* variables are read from examples/react/demo/.env* files.
  envDir: fileURLToPath(new URL('.', import.meta.url)),
  server: {
    // Serve ../*.js, examples/node_modules and js/src, all outside this root.
    fs: { allow: [examplesDir, packageSrcDir] },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
