import { defineConfig } from 'vite';

// Relative base so the built static site works at any path (root, sub-path,
// or a static file host) without a server rewrite.
export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
  },
});
