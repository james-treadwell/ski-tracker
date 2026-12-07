import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Same alias as tsconfig.json's "@/*" paths, so components can be tested.
  resolve: { alias: { '@': fileURLToPath(new URL('.', import.meta.url)) } },
});
