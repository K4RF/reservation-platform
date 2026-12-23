import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, mkdirSync, chmodSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { verifyHttpsEdge } from './edge-smoke.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const arch = process.argv[2] ?? 'amd64'
assert.ok(['amd64', 'arm64'].includes(arch), 'Expected amd64 or arm64')
const project = `reservation-424-smoke-${randomBytes(6).toString('hex')}`
const images = {
  backend: `reservation-424-backend:${arch}`,
  frontend: `reservation-424-frontend:${arch}`,
}
const publicOrigin = 'https://reservation-smoke.example.org'
const random = () => randomBytes(24).toString('hex')
const env = {
  ...process.env,
  COMPOSE_DISABLE_ENV_FILE: '1',
  SMOKE_ARCH: arch,
  SMOKE_BACKEND_START_PERIOD: arch === 'arm64' ? '360s' : '120s',
  SMOKE_BACKEND_IMAGE: images.backend,
  SMOKE_FRONTEND_IMAGE: images.frontend,
  SMOKE_PUBLIC_ORIGIN: publicOrigin,
  SMOKE_DB_PASSWORD: random(),
  SMOKE_ROOT_PASSWORD: random(),
  SMOKE_JWT_SECRET: randomBytes(32).toString('base64'),
}

function command(executable, args, options = {}) {
  const result = spawnSync(executable, args, {
    cwd: root, env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, ...options,
  })
  if (result.error) throw result.error
  return result
}

function checked(executable, args, options) {
  const result = command(executable, args, options)
  assert.equal(result.status, 0, `${executable} ${args[0]} failed (${result.status})`)
  return result.stdout.trim()
}

const docker = (...args) => checked('docker', args)
// Do not launch fixtures against a remote Docker daemon.
const context = JSON.parse(docker('context', 'inspect'))[0]
for (const endpoint of [context.Endpoints.docker.Host, process.env.DOCKER_HOST].filter(Boolean)) {
  assert.match(endpoint, /^(?:npipe:\/\/|unix:\/\/)/, 'Local Docker socket required')
}
assert.equal(docker('info', '--format', '{{.OSType}}'), 'linux')

const revision = process.argv[3] ?? checked('git', ['rev-parse', 'HEAD'])
assert.match(revision, /^[a-f0-9]{40}$/)
for (const [service, image] of Object.entries(images)) {
  const [info] = JSON.parse(docker('image', 'inspect', image))
  assert.equal(info.Architecture, arch)
  assert.equal(info.Os, 'linux')
  assert.equal(info.Config.User, service === 'backend' ? '10001:10001' : '101:101')
  assert.equal(info.Config.Labels['org.opencontainers.image.revision'], revision)
  assert.ok(info.Config.Healthcheck?.Test?.length > 0)
  assert.ok(!info.Config.Env.some((entry) => /^(MYSQL_PASSWORD|JWT_SECRET|GOOGLE_CLIENT_SECRET|REDIS_PASSWORD|KAFKA_KEYSTORE_PASSWORD)=/.test(entry)))
  if (service === 'frontend') {
    assert.equal(info.Config.Labels['io.reservation.public-origin'], publicOrigin)
    assert.equal(info.Config.Labels['io.reservation.catalog-currency'], '')
  }
  console.log(`${service}: ${info.Id} (${info.Size} bytes, ${arch}, user ${info.Config.User})`)
}

// Confirm the default image fails closed without real runtime input. No network, no data mounts.
const rejected = command('docker', ['run', '--rm', '--platform', `linux/${arch}`, '--network', 'none', images.backend])
assert.notEqual(rejected.status, 0, 'Bare production image should not start')
assert.match(rejected.stdout + rejected.stderr, /Invalid production setting spring\.datasource\.url/)
console.log('Production profile rejects missing runtime configuration')

const dir = mkdtempSync(join(tmpdir(), 'reservation-424-smoke-'))
const envFile = join(dir, 'empty.env')
writeFileSync(envFile, '', { mode: 0o600 })
const base = ['compose', '--env-file', envFile, '--project-name', project, '-f', 'infra/production/smoke.compose.yaml']
const compose = (...args) => docker(...base, ...args)

async function request(url, path, expected, init = {}) {
  const response = await fetch(`${url}${path}`, { redirect: 'manual', signal: AbortSignal.timeout(arch === 'arm64' ? 60000 : 10000), ...init })
  assert.equal(response.status, expected, path.split('?')[0])
  return response
}

try {
  // Positive production config validation only: generated fixture values, real read-only
  // configtree mount, and no network or service clients. No real OAuth keys or TLS endpoints.
  const secrets = join(dir, 'configtree')
  mkdirSync(secrets, { mode: 0o755 })
  chmodSync(dir, 0o755)
  for (const [key, value] of Object.entries({
    MYSQL_PASSWORD: random(), REDIS_PASSWORD: random(), JWT_SECRET: randomBytes(32).toString('base64'),
    GOOGLE_CLIENT_ID: `123456789-${random()}.apps.googleusercontent.com`, GOOGLE_CLIENT_SECRET: random(),
  })) writeFileSync(join(secrets, key), value, { mode: 0o644 })
  const checkedConfig = docker('run', '--rm', '--platform', `linux/${arch}`, '--network', 'none', '--read-only', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges:true', '--tmpfs', '/tmp:size=32m,mode=1777',
    '--tmpfs', '/var/lib/reservation/media:size=16m,mode=0770,uid=10001,gid=10001',
    '--mount', `type=bind,source=${secrets},target=/run/secrets/reservation,readonly`,
    '-e', 'DB_URL=jdbc:mysql://mysql.internal:3306/catalog?sslMode=VERIFY_IDENTITY',
    '-e', 'MYSQL_USER=catalog_app', '-e', 'REDIS_HOST=redis.internal', '-e', 'REDIS_PORT=6380',
    '-e', 'REDIS_USERNAME=catalog_app', '-e', `OAUTH2_FRONTEND_BASE_URL=${publicOrigin}`,
    '-e', `OAUTH2_API_ORIGIN=${publicOrigin}`, '-e', 'RESERVATION_KAFKA_ENABLED=false',
    '-e', 'RESERVATION_KAFKA_OUTBOX_ENABLED=false', images.backend, '--check-production-config')
  assert.match(checkedConfig, /Production configuration validated \(no service connections\)/)
  console.log('Production config accepted from read-only synthetic secret files without network or connection factories')
  // Render the production skeleton with synthetic configuration, but never start it.
  const plan = JSON.parse(checked('docker', ['compose', '--env-file', envFile, '--project-name', `${project}-plan`, '-f', 'infra/production/compose.yaml', 'config', '--format', 'json'], {
    env: {
      ...env, BACKEND_IMAGE: images.backend, FRONTEND_IMAGE: images.frontend,
      PUBLIC_ORIGIN: publicOrigin, FRONTEND_PORT: '18080', DB_URL: 'jdbc:mysql://mysql.internal:3306/catalog?sslMode=VERIFY_IDENTITY',
      MYSQL_USER: 'catalog_app', REDIS_HOST: 'redis.internal', REDIS_PORT: '6380', REDIS_USERNAME: 'catalog_app',
      KAFKA_BOOTSTRAP_SERVERS: 'kafka.internal:9093', PRODUCTION_SECRET_DIR: dir, PRODUCTION_TLS_DIR: dir,
      PRODUCTION_MEDIA_VOLUME: `${project}-plan-media`, PRODUCTION_DATA_NETWORK: `${project}-plan-data`,
      JWT_ACCESS_TOKEN_EXPIRATION: '30m', JWT_REFRESH_TOKEN_EXPIRATION: '14d',
    },
  }))
  assert.equal(plan.services.backend.environment.SPRING_PROFILES_ACTIVE, 'production')
  assert.equal(plan.services.backend.environment.RESERVATION_PRODUCTION_PROTECTED_FILES, 'true')
  assert.match(plan.services.backend.environment.JAVA_TOOL_OPTIONS, /trustStore=\/run\/tls\/truststore\.jks/)
  assert.equal(plan.services.backend.environment.JWT_ACCESS_TOKEN_EXPIRATION, '30m')
  assert.equal(plan.services.backend.environment.JWT_REFRESH_TOKEN_EXPIRATION, '14d')
  assert.equal(plan.services.backend.platform, 'linux/amd64')
  assert.equal(plan.services.frontend.platform, 'linux/amd64')
  assert.equal(plan.services.backend.environment.OAUTH2_API_ORIGIN, publicOrigin)
  assert.ok(!plan.services.backend.ports)
  assert.ok(!plan.services.backend.environment.JWT_SECRET)
  assert.ok(plan.services.backend.volumes.filter(mount => mount.type === 'bind').every(mount => mount.read_only && mount.bind.create_host_path === false))
  assert.equal(plan.services.frontend.ports[0].host_ip, '127.0.0.1')
  assert.equal(plan.networks.data.external, true)
  assert.equal(plan.volumes.media.external, true)
  console.log('Production Compose configuration and mount/network boundary verified (no production startup)')
  compose('config', '--quiet')
  console.log(`Starting isolated image smoke (${project})`)
  const started = command('docker', [...base, 'up', '-d', '--wait', '--wait-timeout', arch === 'arm64' ? '600' : '300', '--no-build', '--pull', 'missing'], { stdio: 'inherit' })
  assert.equal(started.status, 0, 'Isolated stack did not become healthy')

  const ids = Object.fromEntries(['backend', 'frontend'].map(service => [service, compose('ps', '-q', service)]))
  for (const [service, id] of Object.entries(ids)) {
    const [info] = JSON.parse(docker('inspect', id))
    assert.equal(info.State.Health.Status, 'healthy')
    assert.equal(info.HostConfig.ReadonlyRootfs, true)
    assert.equal(info.HostConfig.Memory, (service === 'backend' ? 1536 : 128) * 1024 ** 2)
    assert.ok(info.HostConfig.CapDrop.includes('ALL'))
    assert.ok(info.HostConfig.SecurityOpt.some(value => value.startsWith('no-new-privileges')))
    assert.ok(info.HostConfig.Tmpfs['/tmp'])
    assert.equal(docker('exec', id, 'id', '-u'), service === 'backend' ? '10001' : '101')
    assert.equal(info.Mounts.filter(mount => mount.Type === 'bind').length, 0)
    console.log(`${service}: healthy, bounded memory, non-root, read-only root, no host bind`)
  }
  const [backend] = JSON.parse(docker('inspect', ids.backend))
  assert.ok(Object.values(backend.NetworkSettings.Ports ?? {}).every(value => value === null))
  assert.ok(backend.Mounts.some(mount => mount.Destination === '/var/lib/reservation/media' && mount.Type === 'volume' && mount.RW))
  docker('exec', ids.backend, 'sh', '-ec', 'test ! -w /app/app.jar; test ! -e /build; test ! -e /app/.env; test ! -e /app/.local; test -w /var/lib/reservation/media; touch /var/lib/reservation/media/.smoke; rm /var/lib/reservation/media/.smoke')
  docker('exec', ids.frontend, 'sh', '-ec', 'test ! -w /srv/reservation/index.html; test ! -e /build; test ! -e /srv/reservation/.env; test ! -e /srv/reservation/.local; test ! -e /srv/reservation/node_modules')
  const jar = join(dir, 'app.jar')
  docker('cp', `${ids.backend}:/app/app.jar`, jar)
  const entries = checked('jar', ['tf', jar]).split(/\r?\n/)
  assert.ok(entries.includes('BOOT-INF/classes/application-production.yaml'))
  assert.ok(entries.some(entry => entry.startsWith('BOOT-INF/lib/')))
  assert.ok(!entries.some(entry => entry.startsWith('BOOT-INF/classes/') && /(?:^|\/)(?:\.env[^/]*|\.local|fixtures?|raw|test-data)(?:\/|$)|(?:Test|Tests)\.class$/i.test(entry)))
  assert.ok(!entries.some(entry => entry.startsWith('BOOT-INF/classes/') && /(?:^|\/)(?:JWT_SECRET|MYSQL_PASSWORD|REDIS_PASSWORD|GOOGLE_CLIENT_SECRET|KAFKA_KEYSTORE_PASSWORD|MIGRATION_DB_PASSWORD|root-password|scrape-password|grafana-password|users\.acl)$|\.(?:p12|pfx|jks|key|pem)$/i.test(entry)))
  console.log('Boot JAR layout and Media permissions verified')

  const address = compose('port', 'frontend', '8080')
  assert.match(address, /^127\.0\.0\.1:\d+$/)
  const url = `http://${address}`
  const home = await (await request(url, '/', 200)).text()
  assert.match(home, /<div id="root">/)
  for (const route of ['/accommodations/1', '/reservations/1/complete', '/oauth2/callback', '/admin/rooms']) {
    assert.equal(await (await request(url, route, 200)).text(), home)
  }
  const asset = home.match(/src="(\/assets\/[^" ]+\.js)"/)?.[1]
  assert.ok(asset)
  const js = await (await request(url, asset, 200)).text()
  assert.ok(js.includes(publicOrigin))
  assert.ok(!js.includes('http://localhost:8080'))
  assert.ok(!js.includes('/__catalog-demo/'))
  await request(url, '/assets/absent.js', 404)
  for (const route of ['/actuator/health', '/swagger-ui.html', '/v3/api-docs']) await request(url, route, 404)
  await request(url, '/healthz', 200)
  const page = await request(url, '/api/v1/accommodations?page=0&size=1', 200)
  assert.match(page.headers.get('content-type'), /application\/json/)
  assert.deepEqual((await page.json()).content, [])
  await request(url, '/api/v1/reservations', 401)
  await request(url, '/api/v1/accommodations', 401, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
  const jsonPost = data => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) })
  const account = { email: 'container-smoke@example.test', password: random() }
  const member = await (await request(url, '/api/v1/members', 201, jsonPost(account))).json()
  assert.equal(member.role, 'USER')
  const session = await (await request(url, '/api/v1/auth/login', 200, jsonPost(account))).json()
  assert.ok(session.accessToken && session.refreshToken && session.tokenType === 'Bearer')
  const refreshed = await (await request(url, '/api/v1/auth/reissue', 200, jsonPost({ refreshToken: session.refreshToken }))).json()
  assert.ok(refreshed.accessToken && refreshed.tokenType === 'Bearer')
  const bearer = { authorization: `Bearer ${refreshed.accessToken}` }
  await request(url, '/api/v1/reservations', 200, { headers: bearer })
  await request(url, '/api/v1/accommodations', 403, { ...jsonPost({}), headers: { ...bearer, 'content-type': 'application/json' } })
  await request(url, '/api/v1/auth/logout', 204, { method: 'POST', headers: bearer })
  await request(url, '/api/v1/auth/reissue', 401, jsonPost({ refreshToken: session.refreshToken }))
  const oauth = await request(url, `/api/v1/auth/oauth2/google/start?state=${randomBytes(24).toString('base64url')}`, 302)
  assert.equal(oauth.headers.get('location'), '/oauth2/authorization/google')
  const provider = await request(url, '/oauth2/authorization/google', 302, { headers: { cookie: oauth.headers.get('set-cookie')?.split(';')[0] ?? '', forwarded: 'host=untrusted.invalid;proto=https', 'x-forwarded-host': 'untrusted.invalid' } })
  assert.match(provider.headers.get('location'), /^https:\/\/accounts\.google\.com\//)
  assert.ok(!new URL(provider.headers.get('location')).searchParams.get('redirect_uri').includes('untrusted.invalid'))
  // Do not follow a Google redirect or use any external account.
  console.log('SPA direct routes, assets/404, MySQL signup/login, Redis reissue/logout, API authorization and OAuth proxy redirect verified')
  if (arch === 'amd64') await verifyHttpsEdge({ root, dir, project, images, arch, publicOrigin, account, env })
} finally {
  // Only this random project and its volumes; never the user's development stack.
  const cleanup = command('docker', [...base, 'down', '--volumes', '--remove-orphans'], { stdio: 'inherit' })
  rmSync(dir, { recursive: true, force: true })
  assert.equal(cleanup.status, 0, 'Isolated Compose cleanup failed')
}
