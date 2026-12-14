import { loadEnv } from 'vite'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { localDemoPhotos } from './scripts/local-demo-photos.ts'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), ['API_PROXY_', 'VITE_DEMO_CATALOG_PHOTOS'])

  return {
    plugins: [
      react(),
      ...(mode === 'development' && env.VITE_DEMO_CATALOG_PHOTOS === 'true'
        ? [localDemoPhotos()]
        : []),
    ],
    test: {
      environment: 'jsdom',
      setupFiles: ['./src/test/setup.ts'],
    },
    server: {
      proxy: {
        '/api': {
          target: env.API_PROXY_TARGET || 'http://localhost:8080',
          changeOrigin: true,
        },
      },
    },
  }
})
