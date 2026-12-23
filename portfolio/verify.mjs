import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { assetNames, inspectApprovedDeploymentPlan } from './deployment-plan.mjs'

const args = process.argv.slice(2)
assert.ok(args.length === 0 || (args.length === 1 && args[0] === '--live'), 'Use --live only for the approved public site')
const live = args[0] === '--live'
const dist = new URL('./dist/', import.meta.url)
const root = fileURLToPath(new URL('../', import.meta.url))
const plan = await inspectApprovedDeploymentPlan(root)
const rights = plan.catalogRights
const origin = live ? plan.target.origin : 'http://127.0.0.1:5095'

if (live) {
  const insecureOrigin = origin.replace('https:', 'http:')
  const response = await fetch(insecureOrigin, { redirect: 'manual', signal: AbortSignal.timeout(10000) })
  assert.ok([301, 302, 307, 308].includes(response.status), 'Expected HTTP to HTTPS redirect')
  const location = response.headers.get('location')
  assert.ok(location, 'Missing HTTPS redirect location')
  assert.equal(new URL(location, insecureOrigin).href, `${origin}/`)
  console.log('Approved public site redirects HTTP to HTTPS (read-only check).')
}

async function get(path, status, type) {
  const response = await fetch(new URL(path, origin), { redirect: 'manual', signal: AbortSignal.timeout(live ? 10000 : 5000) })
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
  assert.match(html, /가상 숙소 · AI 생성 이미지 · 실예약을 받지 않는 포트폴리오/, route)
  for (const form of html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
    assert.match(form[1], /\baction="\/explore"/i, route)
    assert.match(form[1], /\bmethod="get"/i, route)
    assert.deepEqual([...form[2].matchAll(/\bname="([^"]+)"/gi)].map(match => match[1]).sort(), ['city', 'guests'], route)
    assert.doesNotMatch(form[2], /<(?:input|textarea)\b/i, route)
  }
  for (const script of html.matchAll(/<script\b([^>]*)>/gi)) assert.match(script[1], /\bsrc="\/assets\/explore\.js"/, route)
  assert.equal(html, await readFile(new URL(file, dist), 'utf8'), route)
}

for (const name of assetNames) {
  const type = name.endsWith('.webp') ? /image\/webp/ : name.endsWith('.css') ? /text\/css/ : /javascript/
  const response = await get(`/assets/${name}`, 200, type)
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), await readFile(new URL(`assets/${name}`, dist)), name)
  if (name.endsWith('.webp')) assert.match(response.headers.get('cache-control') ?? '', /max-age=86400/)
}

const invalidPaths = [
  '/stays/unknown', '/unknown', '/assets/missing.webp', '/api/v1/accommodations',
  '/api/v1/reservations', '/login', '/oauth2/authorization/google', '/admin', '/firebase.json', '/.env',
  '/api/v1/auth/login', '/api/v1/auth/reissue', '/api/v1/members', '/api/v1/auth/oauth2/google/start',
  '/login/oauth2/code/google', '/oauth2/callback', '/actuator/health', '/swagger-ui.html',
]
for (const path of invalidPaths) {
  const response = await get(path, 404, /text\/html/)
  assert.match(await response.text(), /페이지를 찾을 수 없습니다/, path)
}

assert.deepEqual(await inspectApprovedDeploymentPlan(root), plan, 'Deployment plan or rights evidence changed during HTTP verification')
console.log(`Checked ${routes.size} routes, ${assetNames.length} assets and ${invalidPaths.length} 404 responses.`)
console.log(`Rights: ${rights.fictionalStays} fictional stays · ${rights.photoFiles} reviewed AI files · existing static release only (${rights.rightsSha256}).`)
console.log(`${plan.fileCount} deployable files · ${plan.totalBytes} bytes · SHA-256 manifest ${plan.manifestSha256}`)
