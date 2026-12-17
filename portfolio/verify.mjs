import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const origin = 'http://127.0.0.1:5095'
const dist = new URL('./dist/', import.meta.url)
const hosting = JSON.parse(await readFile(new URL('../firebase.json', import.meta.url), 'utf8')).hosting
const project = JSON.parse(await readFile(new URL('../.firebaserc', import.meta.url), 'utf8')).projects.default
const site = 'reservation-platform-portfolio'

assert.equal(project, site)
assert.equal(hosting.site, site)
assert.equal(hosting.public, 'portfolio/dist')
assert.deepEqual(hosting.rewrites, [
  { source: '/explore', destination: '/pages/explore.html' },
  { source: '/stays/tide-house', destination: '/pages/tide-house.html' },
  { source: '/stays/pine-house', destination: '/pages/pine-house.html' },
  { source: '/stays/courtyard-stay', destination: '/pages/courtyard-stay.html' },
])

async function get(path, status, type) {
  const response = await fetch(new URL(path, origin), { redirect: 'manual', signal: AbortSignal.timeout(5000) })
  assert.equal(response.status, status, path)
  assert.match(response.headers.get('content-type') ?? '', type, path)
  return response
}

const routes = new Map([
  ['/', ['index.html', /Somewhere you/]],
  ['/explore?city=제주&guests=2', ['pages/explore.html', /머물 곳을 찾아보세요/]],
  ['/stays/tide-house?city=제주&guests=2', ['pages/tide-house.html', /Tide House/]],
  ['/stays/pine-house', ['pages/pine-house.html', /Pine House/]],
  ['/stays/courtyard-stay', ['pages/courtyard-stay.html', /Courtyard Stay/]],
])
for (const [route, [file, heading]] of routes) {
  const response = await get(route, 200, /text\/html/)
  const policy = response.headers.get('content-security-policy') ?? ''
  assert.match(policy, /connect-src 'none'/, route)
  assert.match(policy, /form-action 'self'/, route)
  assert.match(policy, /frame-ancestors 'none'/, route)
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
  const html = await response.text()
  assert.match(html, heading, route)
  assert.equal(html, await readFile(new URL(file, dist), 'utf8'), route)
}

const assetNames = (await readdir(new URL('assets/', dist))).sort()
assert.deepEqual(assetNames, [
  'courtyard.webp', 'explore.js', 'home-a1-1600.webp', 'home-a1-800.webp',
  'pine-house.webp', 'style.css', 'tide-court.webp', 'tide-room.webp',
])
for (const name of assetNames) {
  const type = name.endsWith('.webp') ? /image\/webp/ : name.endsWith('.css') ? /text\/css/ : /javascript/
  const response = await get(`/assets/${name}`, 200, type)
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), await readFile(new URL(`assets/${name}`, dist)), name)
  if (name.endsWith('.webp')) assert.match(response.headers.get('cache-control') ?? '', /max-age=86400/)
}

const invalidPaths = [
  '/stays/unknown', '/unknown', '/assets/missing.webp', '/api/v1/accommodations',
  '/api/v1/reservations', '/login', '/oauth2/authorization/google', '/admin', '/firebase.json', '/.env',
]
for (const path of invalidPaths) {
  const response = await get(path, 404, /text\/html/)
  assert.match(await response.text(), /페이지를 찾을 수 없습니다/, path)
}

const files = [...new Set([...routes.values()].map(([file]) => file)), '404.html', ...assetNames.map((name) => `assets/${name}`)].sort()
const entries = await readdir(dist, { recursive: true, withFileTypes: true })
const paths = entries.filter((entry) => !entry.isDirectory()).map((entry) => {
  assert.ok(entry.isFile(), `Unexpected output entry: ${entry.name}`)
  return relative(fileURLToPath(dist), join(entry.parentPath, entry.name)).split(sep).join('/')
}).sort()
assert.deepEqual(paths, files)
const manifest = createHash('sha256')
let totalBytes = 0
for (const name of files) {
  const content = await readFile(new URL(name, dist))
  totalBytes += content.byteLength
  manifest.update(`${name} ${createHash('sha256').update(content).digest('hex')}\n`)
}
console.log(`Checked ${routes.size} routes, ${assetNames.length} assets and ${invalidPaths.length} 404 responses.`)
console.log(`${files.length} deployable files · ${totalBytes} bytes · SHA-256 manifest ${manifest.digest('hex')}`)
