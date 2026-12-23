import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const [revision, outputArgument] = process.argv.slice(2)
assert.match(revision ?? '', /^[a-f0-9]{40}$/)
assert.ok(outputArgument, 'New output directory required')
const output = resolve(outputArgument)
const scanner = 'aquasec/trivy:0.77.0@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36'
const origin = 'https://reservation-smoke.example.org'
const bind = (source, target, readOnly = true) => ['--mount', `type=bind,source=${source},target=${target}${readOnly ? ',readonly' : ''}`]
function docker(args, timeout = 120000) {
  const result = spawnSync('docker', args, { cwd: root, encoding: 'utf8', timeout, maxBuffer: 16 * 1024 * 1024 })
  assert.equal(result.status, 0, `Docker ${args[0]} failed; review local restricted scanner output/configuration without printing secrets`)
  return result.stdout.trim()
}
async function digest(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}
const [context] = JSON.parse(docker(['context', 'inspect']))
for (const endpoint of [context.Endpoints.docker.Host, process.env.DOCKER_HOST].filter(Boolean)) assert.match(endpoint, /^(?:npipe:\/\/|unix:\/\/)/)
assert.equal(docker(['info', '--format', '{{.OSType}}']), 'linux')
// Never overwrite an earlier reviewed package.
mkdirSync(output, { mode: 0o700 })
const temp = mkdtempSync(join(tmpdir(), 'reservation-429-scan-'))
try {
  const cache = process.env.RELEASE_TRIVY_CACHE ? resolve(process.env.RELEASE_TRIVY_CACHE) : join(temp, 'cache')
  if (!process.env.RELEASE_TRIVY_CACHE) mkdirSync(cache)
  else {
    const rel = relative(realpathSync(join(root, '.local')), realpathSync(cache))
    assert.ok(rel && !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`), 'Reuse only a dedicated ignored local cache')
    assert.ok(statSync(cache).isDirectory())
  }
  const results = []
  for (const service of ['backend', 'frontend']) {
    const tag = `reservation-424-${service}:amd64`
    const [image] = JSON.parse(docker(['image', 'inspect', tag]))
    assert.equal(image.Config.Labels['org.opencontainers.image.revision'], revision)
    assert.equal(image.Os, 'linux'); assert.equal(image.Architecture, 'amd64')
    assert.equal(image.Config.User, service === 'backend' ? '10001:10001' : '101:101')
    if (service === 'frontend') assert.equal(image.Config.Labels['io.reservation.public-origin'], origin)
    assert.ok(image.Config.Env.every(entry => !/^(MYSQL_PASSWORD|REDIS_PASSWORD|JWT_SECRET|GOOGLE_CLIENT_SECRET|KAFKA_KEYSTORE_PASSWORD)=/.test(entry)))
    const archive = `${service}.tar`, path = join(output, archive)
    docker(['save', '--platform', 'linux/amd64', '-o', path, tag])
    assert.equal(docker(['image', 'inspect', '--format', '{{.Id}}', tag]), image.Id, 'Image tag changed during archive creation')
    const archiveSha256 = await digest(path)
    // Exact image archive only; never mount Docker socket or transmit image to a registry.
    // Raw scanner JSON stays outside the artifact, regardless of scan result.
    docker(['run', '--rm', ...bind(output, '/archives'), ...bind(temp, '/report', false), ...bind(cache, '/cache', false), scanner,
      'image', '--input', `/archives/${archive}`, '--scanners', 'vuln,secret', '--cache-dir', '/cache', '--timeout', '10m', '--quiet', '--format', 'json', '--output', `/report/${service}.json`], 720000)
    const report = JSON.parse(readFileSync(join(temp, `${service}.json`), 'utf8'))
    assert.equal(report.SchemaVersion, 2, 'Unexpected scanner schema')
    assert.ok(report.ArtifactName && report.ArtifactType && Array.isArray(report.Results), 'Incomplete scan report')
    const vulnerabilities = report.Results.flatMap(result => result.Vulnerabilities ?? [])
    const high = vulnerabilities.filter(item => item.Severity === 'HIGH').length
    const critical = vulnerabilities.filter(item => item.Severity === 'CRITICAL').length
    const secrets = report.Results.reduce((count, result) => count + (result.Secrets?.length ?? 0), 0)
    console.log(`${service}: High=${high}, Critical=${critical}, secret findings=${secrets}`)
    assert.equal(high + critical + secrets, 0, 'Image candidate rejected by release security gate')
    assert.equal(await digest(path), archiveSha256, 'Archive changed during scan')
    results.push({ service, archive, archiveSha256, bytes: statSync(path).size, localImageId: image.Id, high, critical, secrets })
  }
  writeFileSync(join(output, 'image-manifest.json'), JSON.stringify({ schemaVersion: 1, revision, mode: 'dynamic-candidate', deploy: false, registryPushed: false, publicOrigin: origin, architecture: 'linux/amd64', scanner, scannedAt: new Date().toISOString(), images: results }, null, 2) + '\n', { flag: 'wx' })
  console.log('Immutable scanned image archives prepared (not registry manifest digests)')
} finally {
  // Only this generated directory; never remove an operator-provided cache.
  assert.equal(dirname(resolve(temp)), resolve(tmpdir()))
  rmSync(temp, { recursive: true, force: true })
}
