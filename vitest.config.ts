import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      'nestjs-nosana': resolve(__dirname, 'src/index.ts'),
    },
  },
});
