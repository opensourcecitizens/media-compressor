import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import commonjs from 'vite-plugin-commonjs';

const examplesDir = fileURLToPath(new URL('../..', import.meta.url));

export default defineConfig({
  // The components in ../ are CommonJS (require/module.exports) so they
  // also run under plain `node` for react:demo. Vite's dev server only
  // converts CJS inside node_modules; this plugin does it for them too.
  // `vite build` (Rolldown) handles CJS itself, so it's dev-only.
  plugins: [{ ...commonjs(), apply: 'serve' }],
  // The package's compressor IIFEs export nothing; see shims/.
  resolve: {
    alias: ['imageCompressor', 'videoCompressor'].map((name) => ({
      find: new RegExp(`^media-compressor/browser/${name}$`),
      replacement: fileURLToPath(new URL(`./shims/${name}.js`, import.meta.url)),
    })),
  },
  // VITE_* variables are read from examples/react/demo/.env* files.
  envDir: fileURLToPath(new URL('.', import.meta.url)),
  server: {
    // Serve ../*.js and examples/node_modules, which sit outside this root.
    fs: { allow: [examplesDir] },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
