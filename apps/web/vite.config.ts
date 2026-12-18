import { resolve } from 'node:path'
import { defineConfig } from 'vite'

const root = resolve(import.meta.dirname, '../..')

export default defineConfig(({ mode }) => ({
  cacheDir: resolve(root, 'node_modules/.openpiano/' + mode),
  base: '/',
  publicDir: resolve(root, 'public'),
  build: {
    outDir: resolve(root, 'dist'),
    emptyOutDir: true,
    license: { fileName: 'third-party.md' },
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'three-core', test: /three\/build\/three\.core\.js/ },
            { name: 'three-renderer', test: /three\/build\/three\.module\.js/ },
          ],
        },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    fs: {
      allow: [root],
      deny: [
        '.env',
        '.env.*',
        '*.{crt,pem}',
        '**/.git/**',
        '**/.work/**',
        '**/.venv/**',
        '**/exports/**',
      ],
    },
    watch: {
      ignored: [
        '**/.work/**',
        '**/.venv/**',
        '**/exports/**',
        '**/art/**/*.py',
        '**/art/**/__pycache__/**',
      ],
    },
  },
  optimizeDeps: { noDiscovery: true, include: ['lucide', 'three', 'mediabunny', 'opensheetmusicdisplay'] },
}))
