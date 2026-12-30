import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://shneurgreenberg.github.io',
  base: '/projects-hub',
  trailingSlash: 'always',
  output: 'static',
  build: {
    assets: '_astro',
  },
});
