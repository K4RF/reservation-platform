import { createReadStream, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'
import { demoCatalogPhotos } from '../src/utils/demoCatalogPhotos.ts'

// Explicit allowlist; never serve arbitrary files from .local or carry these assets into dist.
const assets = new Map<string, URL>([
  [
    demoCatalogPhotos.accommodation,
    new URL('../../.local/catalog-demo-images/demo-stay.png', import.meta.url),
  ],
  [
    demoCatalogPhotos.room,
    new URL('../../.local/catalog-demo-images/demo-room.png', import.meta.url),
  ],
])

export function localDemoPhotos(): Plugin {
  return {
    name: 'local-demo-catalog-photos',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const route = request.url?.split('?')[0] ?? ''
        const asset = assets.get(route)
        if (!asset || (request.method !== 'GET' && request.method !== 'HEAD')) return next()
        const path = fileURLToPath(asset)
        const info = statSync(path, { throwIfNoEntry: false })
        if (!info?.isFile()) {
          response.statusCode = 404
          response.end()
          return
        }
        const etag = `W/"${info.size}-${Math.trunc(info.mtimeMs)}"`
        response.setHeader('Content-Type', 'image/png')
        response.setHeader('Cache-Control', 'private, max-age=3600')
        response.setHeader('ETag', etag)
        if (request.headers['if-none-match'] === etag) {
          response.statusCode = 304
          response.end()
          return
        }
        response.setHeader('Content-Length', info.size)
        if (request.method === 'HEAD') {
          response.end()
          return
        }
        const file = createReadStream(path)
        file.once('error', () => response.destroy())
        response.once('close', () => file.destroy())
        file.pipe(response)
      })
    },
  }
}
