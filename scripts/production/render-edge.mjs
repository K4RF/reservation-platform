import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const template = readFileSync(new URL('../../infra/production/edge.nginx.conf.template', import.meta.url), 'utf8')

export function renderEdge(origin, { frontendPort = 18080, isolated = false } = {}) {
  const url = new URL(origin)
  assert.equal(url.origin, origin, 'Use the exact HTTPS origin without path, credentials or trailing slash')
  assert.equal(url.protocol, 'https:')
  assert.equal(url.port, '', 'Public origin must use standard HTTPS port')
  const host = url.hostname
  assert.match(host, /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/)
  assert.ok(host.length <= 253 && !host.startsWith('localhost.') && !/\.(?:localhost|local|test|invalid|example)$/.test(host))
  assert.ok(Number.isInteger(frontendPort) && frontendPort >= 1024 && frontendPort <= 65535)
  const values = {
    HOST: host, HTTP_PORT: isolated ? 8080 : 80, HTTPS_PORT: isolated ? 8443 : 443,
    UPSTREAM: isolated ? 'frontend:8080' : `127.0.0.1:${frontendPort}`,
  }
  const config = template.replace(/@@([A-Z_]+)@@/g, (_, key) => {
    assert.ok(Object.hasOwn(values, key), 'Unknown edge template placeholder')
    return String(values[key])
  })
  assert.ok(!config.includes('@@'))
  return config
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [origin, port, ...extra] = process.argv.slice(2)
  assert.ok(origin && extra.length === 0, 'Usage: node scripts/production/render-edge.mjs <approved-https-origin> [frontend-loopback-port]')
  process.stdout.write(renderEdge(origin, { frontendPort: port === undefined ? 18080 : Number(port) }))
}
