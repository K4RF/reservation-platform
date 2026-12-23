import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'node:http'
import { cp, mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inspectApprovedDeploymentPlan, deployableFiles, rewrites } from './deployment-plan.mjs'
import { verifyPortfolio } from './verify.mjs'
import { verifyStaticArtifact } from '../scripts/production/release-guard.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const revision = 'a'.repeat(40) // isolated fixture, not a cloud release ID

test('live smoke refuses a redirect off the pinned HTTPS origin without following it', async () => {
  let calls = 0
  await assert.rejects(() =>
    verifyPortfolio({
      live: true,
      fetcher: async (target, options) => {
        calls++
        assert.equal(String(target), 'http://reservation-platform-portfolio.web.app')
        assert.equal(options.redirect, 'manual')
        return new Response(null, { status: 302, headers: { location: 'https://example.invalid/' } })
      },
    }),
  )
  assert.equal(calls, 1)
})

test('isolated release switch detects failure and restores a separately verified static artifact', async (t) => {
  const plan = await inspectApprovedDeploymentPlan(root)
  const config = JSON.parse(await readFile(join(root, 'firebase.json'), 'utf8')).hosting
  const owned = await mkdtemp(join(tmpdir(), 'reservation-431-recovery-'))
  const backup = join(owned, 'backup'),
    candidate = join(owned, 'candidate'),
    recovered = join(owned, 'recovered')
  t.after(async () => {
    await rm(owned, { recursive: true, force: true })
  })
  await mkdir(backup)
  await cp(join(root, 'portfolio', 'dist'), join(backup, 'dist'), { recursive: true })
  await writeFile(join(backup, 'plan.json'), JSON.stringify({ revision, ...plan }))
  await verifyStaticArtifact(root, backup, revision, plan.manifestSha256)
  await cp(backup, candidate, { recursive: true })

  let active = backup,
    outage = false,
    widened = false,
    missing = false
  // A private HTTP fixture mirrors only the approved static routes/headers. It
  // models release pointer changes, not the Firebase release-management API.
  const server = createServer(async (req, res) => {
    try {
      const path = new URL(req.url, 'http://127.0.0.1').pathname
      if (outage) {
        res.writeHead(503)
        res.end()
        return
      }
      const rewrite = rewrites.find((entry) => entry.source === path)
      const file = path === '/' ? 'index.html' : (rewrite?.destination.slice(1) ?? path.slice(1))
      const exists = deployableFiles.includes(file) && file !== '404.html'
      const body = await readFile(join(active, 'dist', exists ? file : '404.html'))
      const type =
        !exists || file.endsWith('.html')
          ? 'text/html'
          : file.endsWith('.webp')
            ? 'image/webp'
            : file.endsWith('.css')
              ? 'text/css'
              : 'application/javascript'
      for (const header of config.headers[0].headers) res.setHeader(header.key, header.value)
      if (file.endsWith('.webp')) res.setHeader('Cache-Control', 'public, max-age=86400')
      res.setHeader('Content-Type', type)
      res.statusCode = exists || widened ? 200 : 404
      res.end(missing && path === '/' ? Buffer.alloc(0) : body)
    } catch {
      res.writeHead(500)
      res.end()
    }
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const fetcher = (target, options) => {
    const url = new URL(target)
    assert.equal(url.origin, 'http://127.0.0.1:5095')
    assert.equal(options.method, 'GET')
    assert.equal(options.redirect, 'manual')
    return fetch(`http://127.0.0.1:${server.address().port}${url.pathname}${url.search}`, options)
  }
  const smoke = () => verifyPortfolio({ fetcher })
  const baseline = await smoke()
  assert.equal(baseline.requests, 31)
  assert.equal(baseline.manifestSha256, plan.manifestSha256)

  outage = true
  await assert.rejects(smoke, /\//)
  outage = false
  missing = true
  await assert.rejects(smoke)
  missing = false
  widened = true
  await assert.rejects(smoke, /stays\/unknown/)
  widened = false
  await assert.rejects(
    () => verifyPortfolio({ fetcher: () => Promise.reject(new Error('simulated offline')) }),
    /simulated offline/,
  )

  // Switch to an altered candidate only in the fixture. Neither the approved
  // backup nor the original build tree is changed by the incident simulation.
  const preFailure = performance.now()
  const asset = join(candidate, 'dist', 'assets', 'tide-room.webp')
  const bad = Buffer.from(await readFile(asset))
  bad[bad.length - 1] ^= 1
  await writeFile(asset, bad)
  active = candidate
  await assert.rejects(smoke, /tide-room\.webp/)
  await assert.rejects(() => verifyStaticArtifact(root, candidate, revision, plan.manifestSha256))

  // Reconstruct in a fresh directory, prove exact bytes/rights and only then
  // switch the fixture to the recovered release. A bad backup cannot be used.
  await cp(backup, recovered, { recursive: true })
  assert.equal(await verifyStaticArtifact(root, recovered, revision, plan.manifestSha256), plan.manifestSha256)
  active = recovered
  const restored = await smoke()
  assert.equal(restored.manifestSha256, baseline.manifestSha256)
  assert.equal(restored.rightsSha256, baseline.rightsSha256)
  assert.equal(restored.bodyBytes, baseline.bodyBytes)
  t.diagnostic(
    JSON.stringify({
      scope: 'local-http-fixture',
      liveMutation: false,
      files: plan.fileCount,
      bytes: plan.totalBytes,
      probes: restored.requests,
      restoredManifest: restored.manifestSha256,
      recoveryMs: Math.round(performance.now() - preFailure),
      responseBytes: restored.bodyBytes,
    }),
  )
})
