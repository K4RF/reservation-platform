import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { join, resolve } from 'node:path'
import { assetNames, inspectApprovedDeploymentPlan } from './deployment-plan.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
export async function verifyPortfolio({ repository = root, live = false, fetcher = fetch } = {}) {
  const started = performance.now()
  let requests = 0,
    bodyBytes = 0
  const dist = join(repository, 'portfolio', 'dist')
  const plan = await inspectApprovedDeploymentPlan(repository)
  const rights = plan.catalogRights
  const origin = live ? plan.target.origin : 'http://127.0.0.1:5095'

  if (live) {
    const insecureOrigin = origin.replace('https:', 'http:')
    const response = await request(insecureOrigin)
    await response.body?.cancel()
    assert.ok([301, 302, 307, 308].includes(response.status), 'Expected HTTP to HTTPS redirect')
    const location = response.headers.get('location')
    assert.ok(location, 'Missing HTTPS redirect location')
    assert.equal(new URL(location, insecureOrigin).href, `${origin}/`)
  }

  async function request(url) {
    requests++
    return fetcher(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(live ? 10000 : 5000) })
  }

  async function readBounded(response, maxBytes, path) {
    assert.ok(response.body, `Missing body: ${path}`)
    const reader = response.body.getReader()
    const chunks = []
    let length = 0
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        length += value.byteLength
        assert.ok(length <= maxBytes, `Body limit exceeded: ${path}`)
        chunks.push(Buffer.from(value))
      }
    } catch (error) {
      await reader.cancel().catch(() => {})
      throw error
    } finally {
      reader.releaseLock()
    }
    bodyBytes += length
    return Buffer.concat(chunks, length)
  }

  async function get(path, status, type) {
    const response = await request(new URL(path, origin))
    if (response.status !== status || !type.test(response.headers.get('content-type') ?? ''))
      await response.body?.cancel()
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
    const expected = await readFile(join(dist, file))
    const response = await get(route, 200, /text\/html/)
    const policy = response.headers.get('content-security-policy') ?? ''
    assert.match(policy, /connect-src 'none'/, route)
    assert.match(policy, /form-action 'self'/, route)
    assert.match(policy, /frame-ancestors 'none'/, route)
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
    const html = (await readBounded(response, expected.length, route)).toString('utf8')
    assert.match(html, heading, route)
    assert.match(html, /가상 숙소 · AI 생성 이미지 · 실예약을 받지 않는 포트폴리오/, route)
    for (const form of html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
      assert.match(form[1], /\baction="\/explore"/i, route)
      assert.match(form[1], /\bmethod="get"/i, route)
      assert.deepEqual(
        [...form[2].matchAll(/\bname="([^"]+)"/gi)].map((match) => match[1]).sort(),
        ['city', 'guests'],
        route,
      )
      assert.doesNotMatch(form[2], /<(?:input|textarea)\b/i, route)
    }
    for (const script of html.matchAll(/<script\b([^>]*)>/gi))
      assert.match(script[1], /\bsrc="\/assets\/explore\.js"/, route)
    assert.equal(html, expected.toString('utf8'), route)
  }

  for (const name of assetNames) {
    const type = name.endsWith('.webp') ? /image\/webp/ : name.endsWith('.css') ? /text\/css/ : /javascript/
    const response = await get(`/assets/${name}`, 200, type)
    const expected = await readFile(join(dist, 'assets', name))
    assert.deepEqual(await readBounded(response, expected.length, name), expected, name)
    if (name.endsWith('.webp')) assert.match(response.headers.get('cache-control') ?? '', /max-age=86400/)
  }

  const invalidPaths = [
    '/stays/unknown',
    '/unknown',
    '/assets/missing.webp',
    '/api/v1/accommodations',
    '/api/v1/reservations',
    '/login',
    '/oauth2/authorization/google',
    '/admin',
    '/firebase.json',
    '/.env',
    '/api/v1/auth/login',
    '/api/v1/auth/reissue',
    '/api/v1/members',
    '/api/v1/auth/oauth2/google/start',
    '/login/oauth2/code/google',
    '/oauth2/callback',
    '/actuator/health',
    '/swagger-ui.html',
  ]
  for (const path of invalidPaths) {
    const response = await get(path, 404, /text\/html/)
    assert.match((await readBounded(response, 32768, path)).toString('utf8'), /페이지를 찾을 수 없습니다/, path)
  }

  assert.deepEqual(
    await inspectApprovedDeploymentPlan(repository),
    plan,
    'Deployment plan or rights evidence changed during HTTP verification',
  )
  return {
    status: 'PASS',
    mode: live ? 'live-read-only' : 'emulator',
    requests,
    routes: routes.size,
    assets: assetNames.length,
    notFound: invalidPaths.length,
    bodyBytes,
    durationMs: Math.round(performance.now() - started),
    manifestSha256: plan.manifestSha256,
    rightsSha256: rights.rightsSha256,
    checkedAt: new Date().toISOString(),
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2)
  assert.ok(
    args.length === 0 || (args.length === 1 && args[0] === '--live'),
    'Use --live only for the approved public site',
  )
  try {
    console.log(JSON.stringify(await verifyPortfolio({ live: args[0] === '--live' })))
  } catch (error) {
    // Assertion diffs may include arbitrary remote content. Emit only a bounded,
    // non-content-derived failure classification; no response body or headers.
    console.error(
      JSON.stringify({
        status: 'FAIL',
        category: error instanceof assert.AssertionError ? 'HTTP_OR_INTEGRITY' : 'TRANSPORT_OR_SOURCE',
        checkedAt: new Date().toISOString(),
      }),
    )
    process.exitCode = 1
  }
}
