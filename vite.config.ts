import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';
import { devMockApi } from './scripts/devMockApi.js';

export default defineConfig({
  // MOCK_API=1 adds sample /api/* answers to the dev server only (see scripts/devMockApi.ts).
  plugins: [react(), tailwindcss(), ...(process.env['MOCK_API'] === '1' ? [devMockApi()] : [])],
  build: {
    sourcemap: false,
  },
  test: {
    restoreMocks: true,
    projects: [
      {
        extends: true,
        test: {
          name: 'dom',
          environment: 'jsdom',
          setupFiles: ['./src/test/setup.ts'],
          include: ['src/**/*.test.tsx'],
        },
      },
      {
        // Pure logic and server code run in plain Node: no DOM globals, real Buffer and crypto.
        extends: true,
        test: {
          name: 'node',
          environment: 'node',
          include: [
            'src/lib/**/*.test.ts',
            'src/styles/**/*.test.ts',
            'api/**/*.test.ts',
            'scripts/**/*.test.ts',
          ],
        },
      },
    ],
  },
});
