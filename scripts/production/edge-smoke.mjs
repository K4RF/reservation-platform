import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { renderEdge } from './render-edge.mjs'

// Called only by the owned #424 image smoke after its private stack is healthy.
export async function verifyHttpsEdge({ root, dir, project, images, arch, publicOrigin, account, env }) {
  assert.match(project, /^reservation-424-smoke-[a-f0-9]{12}$/)
  const host = new URL(publicOrigin).hostname
  const network = `${project}_edge`
  const edge = `${project}-https`, client = `${project}-https-client`
  const ownership = `reservation.edge-smoke=${project}`
  const execute = (args, input) => spawnSync('docker', args, { cwd: root, env, input, encoding: 'utf8', timeout: 90000, maxBuffer: 16 * 1024 * 1024 })
  const checked = (args, input) => {
    const result = execute(args, input)
    assert.equal(result.status, 0, `HTTPS fixture Docker ${args[0]} failed (${result.status})`)
    return result.stdout.trim()
  }
  const [net] = JSON.parse(checked(['network', 'inspect', network]))
  assert.equal(net.Labels['com.docker.compose.project'], project)
  const fixtures = join(dir, 'https-fixture'), tls = join(fixtures, 'tls')
  mkdirSync(fixtures, { mode: 0o755 }); mkdirSync(tls, { mode: 0o755 })
  const openssl = process.env.OPENSSL ?? (process.platform === 'win32' ? 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe' : 'openssl')
  function crypto(args) {
    const result = spawnSync(openssl, args, { cwd: fixtures, encoding: 'utf8', timeout: 60000 })
    assert.equal(result.status, 0, 'Synthetic TLS certificate generation failed')
  }
  crypto(['req', '-new', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=reservation-428-fixture-ca', '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign', '-keyout', 'ca-key.pem', '-out', 'ca.pem'])
  crypto(['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-subj', `/CN=${host}`, '-keyout', 'tls/privkey.pem', '-out', 'edge.csr'])
  writeFileSync(join(fixtures, 'extensions.cnf'), `basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:${host}\n`)
  crypto(['x509', '-req', '-in', 'edge.csr', '-CA', 'ca.pem', '-CAkey', 'ca-key.pem', '-set_serial', `0x${randomBytes(16).toString('hex')}`, '-days', '2', '-sha256', '-extfile', 'extensions.cnf', '-out', 'tls/fullchain.pem'])
  writeFileSync(join(fixtures, 'nginx.conf'), renderEdge(publicOrigin, { isolated: true }), { mode: 0o644 })
  // Only disposable fixture material uses these modes for Docker Desktop compatibility.
  for (const file of ['nginx.conf', 'ca.pem', 'tls/fullchain.pem', 'tls/privkey.pem']) chmodSync(join(fixtures, file), 0o644)
  const bind = (source, target) => ['--mount', `type=bind,source=${source},target=${target},readonly`]
  const safe = ['--network', network, '--label', ownership, '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true', '--platform', `linux/${arch}`]
  const edgeArgs = [...safe, '--no-healthcheck', '--network-alias', host, '--tmpfs', '/run/reservation-edge:size=32m,uid=101,gid=101,mode=0750',
    ...bind(join(fixtures, 'nginx.conf'), '/etc/nginx/edge.conf'), ...bind(tls, '/run/tls'), '--entrypoint', 'nginx', images.frontend, '-c', '/etc/nginx/edge.conf', '-g', 'daemon off;']
  const secretValues = [account.password]
  function curl(path, { method = 'GET', body, headers = {}, http = false, insecureHost = false, noCa = false } = {}) {
    const url = `${http ? 'http' : 'https'}://${insecureHost ? 'untrusted.invalid' : host}:${http ? 8080 : 8443}${path}`
    const config = [`url = ${JSON.stringify(url)}`, `request = ${JSON.stringify(method)}`, ...(insecureHost ? [`connect-to = ${JSON.stringify(`untrusted.invalid:8443:${host}:8443`)}`] : []),
      ...(body === undefined ? [] : ['header = "Content-Type: application/json"', `data = ${JSON.stringify(JSON.stringify(body))}`]),
      ...Object.entries(headers).map(([name, value]) => `header = ${JSON.stringify(`${name}: ${value}`)}`)].join('\n')
    const result = execute(['exec', '-i', client, 'curl', '--silent', '--show-error', '--max-time', '15', '--include', '--write-out', '\n%{http_code}', ...(noCa ? [] : ['--cacert', '/run/fixture-ca.pem']), '--config', '-'], config)
    const raw = result.stdout ?? ''
    const cut = raw.lastIndexOf('\n'), code = Number(raw.slice(cut + 1))
    const parts = raw.slice(0, cut).split(/\r?\n\r?\n/)
    const metadata = new Map(parts[0].split(/\r?\n/).slice(1).map(line => { const colon = line.indexOf(':'); return [line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim()] }))
    return { exit: result.status, code, headers: metadata, body: parts.slice(1).join('\n\n') }
  }
  function expect(path, status, options) {
    const result = curl(path, options)
    assert.equal(result.exit, 0, `TLS transport failed for ${path.split('?')[0]}`)
    assert.equal(result.code, status, path.split('?')[0])
    if (!options?.http && status !== 421) assert.match(result.headers.get('strict-transport-security') ?? '', /^max-age=31536000$/)
    return result
  }
  try {
    checked(['run', '--rm', ...edgeArgs.slice(0, edgeArgs.indexOf('-g')), '-t'])
    checked(['run', '-d', '--name', edge, ...edgeArgs])
    checked(['run', '-d', '--name', client, ...safe, '--no-healthcheck', ...bind(join(fixtures, 'ca.pem'), '/run/fixture-ca.pem'), '--entrypoint', 'sh', images.backend, '-ec', 'sleep 600'])
    for (let i = 0; i < 30; i++) {
      if (curl('/').exit === 0) break
      await delay(500)
    }
    assert.notEqual(curl('/', { noCa: true }).exit, 0, 'Untrusted CA accepted')
    assert.notEqual(curl('/', { insecureHost: true }).exit, 0, 'Wrong SNI accepted')
    const redirect = expect('/accommodations/1?guests=2', 308, { http: true })
    assert.equal(redirect.headers.get('location'), `${publicOrigin}/accommodations/1?guests=2`)
    expect('/', 421, { http: true, headers: { Host: 'untrusted.invalid' } })
    expect('/api/v1/auth/login', 400, { http: true, method: 'POST', body: {} })
    expect('/login/oauth2/code/google?error=access_denied', 400, { http: true })
    expect('/', 421, { headers: { Host: 'untrusted.invalid' } })
    const home = expect('/', 200)
    assert.match(home.body, /<div id="root">/)
    for (const path of ['/accommodations/1', '/oauth2/callback', '/admin/rooms']) assert.equal(expect(path, 200).body, home.body)
    const asset = home.body.match(/src="(\/assets\/[^" ]+\.js)"/)?.[1]
    assert.ok(asset)
    assert.match(expect(asset, 200).headers.get('content-type'), /javascript/)
    expect('/assets/unknown.js', 404)
    for (const path of ['/actuator/health', '/swagger-ui.html', '/v3/api-docs', '/prometheus', '/grafana', '/healthz']) expect(path, 404)
    expect('/api/v1/accommodations?page=0&size=1', 200)
    expect('/api/v1/reservations', 401)
    expect('/api/v1/media/999999/content', 404)
    expect('/api/v1/rooms/999999/media', 401)
    // Valid email login and Refresh through HTTPS before testing ingress throttling.
    const auth = JSON.parse(expect('/api/v1/auth/login', 200, { method: 'POST', body: account }).body)
    secretValues.push(auth.accessToken, auth.refreshToken)
    const token = JSON.parse(expect('/api/v1/auth/reissue', 200, { method: 'POST', body: { refreshToken: auth.refreshToken } }).body)
    secretValues.push(token.accessToken)
    expect('/api/v1/reservations', 200, { headers: { Authorization: `Bearer ${token.accessToken}` } })
    const start = expect(`/api/v1/auth/oauth2/google/start?state=${randomBytes(24).toString('base64url')}`, 302)
    const cookie = start.headers.get('set-cookie')?.split(';')[0]
    assert.ok(cookie)
    const provider = expect('/oauth2/authorization/google', 302, { headers: { Cookie: cookie, Forwarded: 'host=untrusted.invalid;proto=http', 'X-Forwarded-Host': 'untrusted.invalid', 'X-Forwarded-Proto': 'http' } })
    const destination = new URL(provider.headers.get('location'))
    assert.equal(destination.hostname, 'accounts.google.com')
    assert.equal(destination.searchParams.get('redirect_uri'), `${publicOrigin}/login/oauth2/code/google`)
    // Callback denial only: never follow the provider or submit credentials to Google.
    const failed = expect('/login/oauth2/code/google?error=access_denied&state=invalid-fixture', 302, { headers: { Cookie: cookie } })
    assert.ok(failed.headers.get('location')?.startsWith(`${publicOrigin}/oauth2/callback#error=`))
    expect('/api;unsafe/v1/auth/login', 400, { method: 'POST', body: {} })
    const ratePaths = ['/api/v1/auth/login', '/api/v1/members', '/api/v1/auth/reissue', '/api/v1/auth/oauth2/exchange', '/api/v1/auth/oauth2/google/start', '/oauth2/authorization/google', '/login/oauth2/code/google', '/api/v1/a%75th/login']
    const attempt = (path, i) => curl(path, { method: path.includes('/auth/oauth2/google/start') || path.startsWith('/oauth2/') || path.startsWith('/login/') ? 'GET' : 'POST', ...(path.startsWith('/api/') && !path.includes('/google/start') ? { body: {} } : {}), headers: { 'X-Forwarded-For': `192.0.2.${i % 240 + 1}`, 'X-Real-IP': `198.51.100.${i % 240 + 1}` } })
    let limited = 0
    for (let i = 0; i < 24; i++) {
      const response = attempt(ratePaths[0], i)
      if (response.code === 429) limited++
    }
    assert.ok(limited > 0, 'Changing forwarded IP bypassed ingress rate limit')
    for (const [index, path] of ratePaths.entries()) {
      let result
      for (let i = 0; i < 5; i++) { result = attempt(path, index * 5 + i); if (result.code === 429) break }
      assert.equal(result?.code, 429, `Missing auth limit for ${path}`)
      assert.equal(result.headers.get('retry-after'), '2')
      assert.equal(result.headers.get('cache-control'), 'no-store')
      assert.match(result.headers.get('strict-transport-security') ?? '', /^max-age=31536000$/)
    }
    expect('/api/v1/accommodations?page=0&size=1', 200)
    expect('/', 200)
    const logs = execute(['logs', edge])
    assert.ok(secretValues.every(value => value && !(logs.stdout + logs.stderr).includes(value)), 'Ingress log leaked credentials')
    assert.ok(!(logs.stdout + logs.stderr).includes('invalid-fixture'), 'Ingress log leaked callback query')
    console.log('HTTPS CA/SNI/Host, redirect/HSTS, SPA/assets, API auth, pinned OAuth routing, private paths and spoof-resistant 429 verified')
  } finally {
    for (const name of [client, edge]) {
      const result = execute(['inspect', name])
      if (result.status === 0) {
        const [container] = JSON.parse(result.stdout)
        assert.equal(container.Config.Labels['reservation.edge-smoke'], project)
        checked(['rm', '-f', name])
      }
    }
  }
}
