import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { createDataFixture } from './data-fixture.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const project = `reservation-426-smoke-${randomBytes(6).toString('hex')}`
const network = `${project}-data`
const volumes = Object.fromEntries(['mysql', 'redis', 'kafka', 'media', 'runtime-secrets', 'runtime-tls'].map(name => [name, `${project}-${name}`]))
const image = 'reservation-426-backend:amd64'
const mysqlImage = 'mysql:8.4@sha256:b3b90af2a6552ae30c266fdb7d5dd55f3afb72404bb78d37fe8a23eb857fd3fb'
const redisImage = 'redis:7.4@sha256:e9b2e45ecd47fbb69b877cf8d045d5cccaaaed52524b6e098b4abe8212994f73'
const kafkaImage = 'apache/kafka:4.3.1@sha256:77e3df9054047a88b520d0cc46e16696d3b22022e1d580aeccd2632df6532837'
const app = `${project}-backend`
const schema = 'secure_fresh'
const upgrade = 'secure_upgrade'
const source = 'reservation.events.v1'
const dlt = `${source}.dlt`
const group = 'reservation-platform-reservation-post-processing-v1'
const endpoint = 'kafka.reservation.internal:9092'
const javaTrust = '-Djavax.net.ssl.trustStore=/run/tls/truststore.jks -Djavax.net.ssl.trustStoreType=JKS -Djavax.net.ssl.trustStorePassword=changeit'
const origin = 'https://reservation-smoke.example.org'
const dbUrl = name => `jdbc:mysql://mysql.reservation.internal:3306/${name}?sslMode=VERIFY_IDENTITY`
const bind = (dir, target) => ['--mount', `type=bind,source=${dir},target=${target},readonly`]
const volume = (name, target) => ['--mount', `type=volume,source=${name},target=${target}`]
let sensitive = []
let env = { ...process.env, COMPOSE_DISABLE_ENV_FILE: '1' }
function sanitize(text) {
  for (const value of sensitive) text = text.replaceAll(value, '[fixture-secret]')
  return text.slice(-2000)
}
function command(args, { input, timeout = 90000, extraEnv = {} } = {}) {
  const result = spawnSync('docker', args, { cwd: root, env: { ...env, ...extraEnv }, input, timeout, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
  if (result.error) return { status: -1, stdout: result.stdout ?? '', stderr: result.error.message }
  return result
}
function checked(args, options) {
  const result = command(args, options)
  assert.equal(result.status, 0, `Docker ${args[0]} failed: ${sanitize(result.stdout + result.stderr)}`)
  return result.stdout.trim()
}
function denied(result, label, reason) {
  assert.notEqual(result.status, 0, `${label} unexpectedly succeeded`)
  assert.match(result.stdout + result.stderr, reason, `${label} did not fail at the intended authorization/TLS boundary`)
}
async function eventually(label, action, timeout = 120000) {
  const deadline = Date.now() + timeout
  let last
  do {
    try { const value = action(); if (value) return value } catch (error) { last = error }
    await delay(1500)
  } while (Date.now() < deadline)
  throw new Error(`Timed out: ${label}${last ? ` (${sanitize(last.message)})` : ''}`)
}

// A random exclusively owned local project, never a remote Docker daemon or dev volume.
const context = JSON.parse(checked(['context', 'inspect']))[0]
for (const host of [context.Endpoints.docker.Host, process.env.DOCKER_HOST].filter(Boolean)) assert.match(host, /^(?:npipe:\/\/|unix:\/\/)/)
assert.equal(checked(['info', '--format', '{{.OSType}}']), 'linux')
const revision = process.argv[2] ?? spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout.trim()
assert.match(revision, /^[a-f0-9]{40}$/)
const [info] = JSON.parse(checked(['image', 'inspect', image]))
assert.equal(info.Config.User, '10001:10001')
assert.equal(info.Architecture, 'amd64')
assert.equal(info.Config.Labels['org.opencontainers.image.revision'], revision)
const dir = mkdtempSync(join(tmpdir(), 'reservation-426-smoke-'))
const emptyEnv = join(dir, 'empty.env')
writeFileSync(emptyEnv, '')
const base = ['compose', '--env-file', emptyEnv, '--project-name', project, '-f', 'infra/production/data.compose.yaml']
const compose = (...args) => checked([...base, ...args], { timeout: 180000 })
const service = name => compose('ps', '-q', name)
const owned = ['--label', `reservation.smoke=${project}`]
const createdVolumes = []
let networkCreated = false
let started = false

try {
  const fixture = createDataFixture(dir, join(root, 'infra/production/data'))
  sensitive = fixture.sensitive
  env = { ...env, PRODUCTION_DATA_NETWORK: network, PRODUCTION_MYSQL_VOLUME: volumes.mysql, PRODUCTION_REDIS_VOLUME: volumes.redis, PRODUCTION_KAFKA_VOLUME: volumes.kafka,
    PRODUCTION_MYSQL_CONFIG_DIR: fixture.mysql, PRODUCTION_REDIS_CONFIG_DIR: fixture.redis, PRODUCTION_KAFKA_CONFIG_DIR: fixture.kafka }
  for (const ref of [mysqlImage, redisImage, kafkaImage]) {
    if (command(['image', 'inspect', ref]).status !== 0) checked(['pull', '--platform', 'linux/amd64', ref], { timeout: 180000 })
  }
  assert.notEqual(command(['network', 'inspect', network]).status, 0, 'Unexpected pre-existing network')
  checked(['network', 'create', '--internal', ...owned, network]); networkCreated = true
  for (const name of Object.values(volumes)) {
    assert.notEqual(command(['volume', 'inspect', name]).status, 0, 'Unexpected pre-existing volume')
    checked(['volume', 'create', ...owned, name]); createdVolumes.push(name)
  }
  const plan = JSON.parse(compose('config', '--format', 'json'))
  for (const [name, config] of Object.entries(plan.services)) {
    assert.ok(!config.ports && config.networks.data && config.volumes.some(mount => mount.type === 'volume'))
    assert.ok(config.volumes.filter(mount => mount.type === 'bind').every(mount => mount.read_only && mount.bind.create_host_path === false), name)
  }
  const [net] = JSON.parse(checked(['network', 'inspect', network]))
  assert.equal(net.Internal, true)
  assert.equal(net.Labels['reservation.smoke'], project)
  console.log('Verified dedicated private network, external volumes and read-only service configuration')

  // Explicit format of this run's freshly created, empty Kafka volume only.
  checked(['run', '--rm', '--network', network, ...owned, ...volume(volumes.kafka, '/var/lib/kafka/data'), '--entrypoint', 'sh', kafkaImage, '-ec', 'test -z "$(ls -A /var/lib/kafka/data)"'])
  const clusterId = randomBytes(16).toString('base64url')
  compose('run', '--rm', '--no-deps', '--entrypoint', '/opt/kafka/bin/kafka-storage.sh', 'kafka', 'format', '-t', clusterId, '-c', '/run/reservation/kafka/server.properties')
  started = true
  compose('up', '-d', '--no-build', '--pull', 'never')
  const rootSql = (sql, name = 'mysql') => checked(['exec', '-i', service(name), 'sh', '-ec', 'export MYSQL_PWD="$(cat /run/reservation/mysql/root-password)"; exec mysql --protocol=socket -uroot -N -B'], { input: sql })
  await eventually('MySQL final server ready', () => rootSql('SELECT @@skip_networking') === '0')
  assert.equal(rootSql('SELECT @@require_secure_transport, @@ssl_cert, @@ssl_ca;'), '1\t/run/reservation/mysql/server.pem\t/run/reservation/mysql/ca.pem')

  const mysqlClient = (role, probe, sql, host = 'mysql.reservation.internal', tls = 'VERIFY_IDENTITY', database = schema) => command(['run', '--rm', '-i', '--network', network, ...owned, ...bind(probe, '/run/probe'), '--entrypoint', 'sh', mysqlImage, '-ec', 'export MYSQL_PWD="$(cat /run/probe/password)"; exec mysql -N -B "$@"', 'sh', '-h', host, '-P', '3306', '-u', role, `--ssl-mode=${tls}`, '--ssl-ca=/run/probe/ca.pem', database], { input: sql })
  const migrationEnv = name => ['-e', `MIGRATION_EXPECTED_SCHEMA=${name}`, '-e', `MIGRATION_DB_URL=${dbUrl(name)}`, '-e', 'MIGRATION_DB_USER=reservation_migrator']
  const migrate = (name, action) => checked(['run', '--rm', '--network', network, ...owned, '--read-only', '--tmpfs', '/tmp:size=128m,mode=1777', ...bind(fixture.appTls, '/run/tls'), ...bind(fixture.migration, '/run/migration'), ...migrationEnv(name), '--entrypoint', 'sh', image, '-ec', `export MIGRATION_DB_PASSWORD="$(cat /run/migration/password)"; exec java ${javaTrust} -Dloader.main=junsik.reservation.migration.SchemaMigration -cp /app/app.jar org.springframework.boot.loader.launch.PropertiesLauncher "$1"`, 'sh', action])
  const roleValues = name => ({ SCHEMA: name, MIGRATION_PASSWORD: fixture.passwords.migration, APP_PASSWORD: fixture.passwords.mysql })
  rootSql(`CREATE DATABASE ${schema}; CREATE DATABASE ${upgrade};\n${fixture.render('mysql-roles.sql.example', roleValues(schema))}\n${fixture.render('mysql-roles.sql.example', roleValues(upgrade)).split(/\r?\n/).filter(line => line.startsWith('GRANT')).join('\n')}`)
  const tlsProbe = mysqlClient('reservation_migrator', fixture.migration, "SHOW SESSION STATUS LIKE 'Ssl_cipher';")
  assert.equal(tlsProbe.status, 0, sanitize(tlsProbe.stdout + tlsProbe.stderr))
  assert.match(tlsProbe.stdout, /Ssl_cipher\s+TLS_/)
  assert.match(migrate(schema, 'inspect'), /EMPTY/)
  assert.match(migrate(schema, 'migrate'), /MANAGED_V6/)
  assert.match(migrate(schema, 'inspect'), /MANAGED_V6/)
  rootSql(`USE ${upgrade};\n${readFileSync(join(root, 'backend/src/main/resources/db/migration/V1__initial_schema.sql'), 'utf8')}\nINSERT INTO members(email,password,role) VALUES ('schema-fixture@example.test','fixture-not-login','USER');`)
  assert.match(migrate(upgrade, 'inspect'), /UNMANAGED_V1/)
  assert.match(migrate(upgrade, 'baseline-1'), /MANAGED_V1/)
  assert.match(migrate(upgrade, 'migrate'), /MANAGED_V6/)
  assert.equal(rootSql(`SELECT COUNT(*) FROM ${upgrade}.members WHERE email='schema-fixture@example.test';`), '1')
  rootSql(fixture.render('mysql-app-grants.sql.example', { SCHEMA: schema }))
  const appQuery = mysqlClient('reservation_app', fixture.sqlApp, "SHOW SESSION STATUS LIKE 'Ssl_cipher'; SELECT COUNT(*) FROM members;")
  assert.equal(appQuery.status, 0, sanitize(appQuery.stderr))
  assert.match(appQuery.stdout, /Ssl_cipher\s+TLS_/)
  denied(mysqlClient('reservation_app', fixture.sqlApp, 'CREATE TABLE forbidden_smoke (id INT)'), 'app DDL', /denied/i)
  denied(mysqlClient('reservation_app', fixture.sqlApp, 'SELECT COUNT(*) FROM flyway_schema_history'), 'app history', /denied/i)
  denied(mysqlClient('reservation_migrator', fixture.migration, 'INSERT INTO members(email,password,role) VALUES (\'forbidden@example.test\',\'fixture\',\'USER\')'), 'migration business write', /denied/i)
  denied(mysqlClient('reservation_app', fixture.sqlApp, 'SELECT 1', 'mysql.reservation.internal', 'DISABLED'), 'MySQL plaintext', /secure transport|insecure transport|Access denied/i)
  const mysqlIp = checked(['inspect', service('mysql'), '--format', `{{(index .NetworkSettings.Networks "${network}").IPAddress}}`])
  denied(mysqlClient('reservation_app', fixture.sqlApp, 'SELECT 1', mysqlIp), 'MySQL wrong SAN', /certificate|hostname|identity/i)
  console.log('MySQL VERIFY_IDENTITY, role separation, fresh V1–V6 and V1 baseline upgrade with retained row verified')

  const redisCli = (role, probe, ...args) => command(['run', '--rm', '--network', network, ...owned, ...bind(probe, '/run/probe'), '--entrypoint', 'sh', redisImage, '-ec', 'export REDISCLI_AUTH="$(cat /run/probe/password)"; exec redis-cli -e --raw --tls --cacert /run/probe/ca.pem -h redis.reservation.internal -p 6380 --user "$@"', 'sh', role, ...args])
  function redisRead(...args) {
    const result = redisCli('reservation_ops', fixture.redisOps, ...args)
    assert.equal(result.status, 0, sanitize(result.stdout + result.stderr))
    return result.stdout.trim()
  }
  await eventually('Redis TLS ACL ready', () => redisRead('PING') === 'PONG')
  assert.equal(redisCli('reservation_app', fixture.redisApp, 'PING').stdout.trim(), 'PONG')
  denied(redisCli('reservation_app', fixture.redisApp, 'GET', 'forbidden:other'), 'Redis key scope', /NOPERM/)
  denied(redisCli('reservation_app', fixture.redisApp, 'CONFIG', 'GET', 'appendonly'), 'Redis admin command', /NOPERM/)
  const dryrun = redisCli('reservation_ops', fixture.redisOps, 'ACL', 'DRYRUN', 'reservation_app', 'FLUSHALL')
  assert.match(dryrun.stdout + dryrun.stderr, /no permissions|NOPERM|not allowed/i)
  denied(redisCli('reservation_app', fixture.redisOps, 'PING'), 'Redis wrong ACL credential', /WRONGPASS|NOAUTH/)
  denied(command(['run', '--rm', '--network', network, ...owned, '--entrypoint', 'redis-cli', redisImage, '-e', '-h', 'redis.reservation.internal', '-p', '6379', 'PING']), 'Redis plaintext port', /refused|connect/i)
  assert.match(redisRead('CONFIG', 'GET', 'appendonly'), /yes/)
  assert.match(redisRead('CONFIG', 'GET', 'maxmemory-policy'), /noeviction/)
  console.log('Redis TLS-only listener, scoped ACL, AOF and noeviction verified')

  const kafkaCommand = (role, tool, ...args) => command(['run', '--rm', '--network', network, ...owned, ...bind(role, '/run/client'), '-e', 'KAFKA_HEAP_OPTS=-Xms128m -Xmx256m', '--entrypoint', `/opt/kafka/bin/${tool}.sh`, kafkaImage, ...args], { timeout: 60000 })
  const kafkaAdmin = (tool, ...args) => {
    const result = kafkaCommand(fixture.kafkaAdmin, tool, '--bootstrap-server', endpoint, '--command-config', '/run/client/client.properties', ...args)
    assert.equal(result.status, 0, sanitize(result.stdout + result.stderr)); return result.stdout.trim()
  }
  const kafkaApp = (tool, ...args) => kafkaCommand(fixture.kafkaApp, tool, '--bootstrap-server', endpoint, '--command-config', '/run/client/client.properties', ...args)
  await eventually('Kafka mTLS admin ready', () => { kafkaAdmin('kafka-topics', '--list'); return true }, 180000)
  for (const topic of [source, dlt]) {
    kafkaAdmin('kafka-topics', '--create', '--topic', topic, '--partitions', '3', '--replication-factor', '1')
    kafkaAdmin('kafka-acls', '--add', '--allow-principal', 'User:CN=reservation-app', '--operation', 'Read', '--operation', 'Write', '--operation', 'Describe', '--topic', topic)
  }
  kafkaAdmin('kafka-acls', '--add', '--allow-principal', 'User:CN=reservation-app', '--operation', 'Read', '--operation', 'Describe', '--group', group)
  kafkaAdmin('kafka-acls', '--add', '--allow-principal', 'User:CN=reservation-app', '--operation', 'IdempotentWrite', '--cluster')
  // TopicCommand --describe also reads topic configs (DescribeConfigs), which
  // the runtime does not need. ListOffsets exercises the scoped Describe ACL.
  const appTopic = kafkaApp('kafka-get-offsets', '--topic', source)
  assert.equal(appTopic.status, 0, sanitize(appTopic.stdout + appTopic.stderr))
  assert.equal(appTopic.stdout.split(/\r?\n/).filter(line => line.startsWith(`${source}:`)).length, 3)
  denied(kafkaApp('kafka-acls', '--list'), 'Kafka app admin', /authorization|not authorized/i)
  // Kafka hides unauthorized topics from ListTopics; the administrator and
  // application checks above establish that the topic actually exists.
  const ungranted = kafkaCommand(fixture.kafkaDenied, 'kafka-topics', '--bootstrap-server', endpoint, '--command-config', '/run/client/client.properties', '--describe', '--topic', source)
  denied(ungranted, 'Kafka ungranted client cert', /authorization|not authorized|does not exist as expected/i)
  denied(kafkaCommand(fixture.kafkaDenied, 'kafka-acls', '--bootstrap-server', endpoint, '--command-config', '/run/client/client.properties', '--list'), 'Kafka ungranted administrative access', /authorization|not authorized/i)
  denied(kafkaCommand(fixture.kafkaNoClient, 'kafka-topics', '--bootstrap-server', endpoint, '--command-config', '/run/client/client.properties', '--list'), 'Kafka missing client certificate', /ssl|handshake|authentication|timeout|timed out/i)
  console.log('Kafka mTLS, pre-created three-partition Source/DLT and restricted topic/group/idempotent ACL verified')

  const mountIds = () => Object.fromEntries(['mysql', 'redis', 'kafka'].map(name => {
    const [state] = JSON.parse(checked(['inspect', service(name)]))
    assert.ok(Object.values(state.NetworkSettings.Ports ?? {}).every(value => value === null))
    assert.ok(state.Mounts.some(mount => mount.Name === volumes[name] && mount.RW))
    return [name, state.Mounts.find(mount => mount.Name === volumes[name]).Name]
  }))
  const initialVolumes = mountIds()
  // Seed dedicated synthetic Linux volumes as root, then mount read-only for
  // the actual UID 10001 runtime. The migration, broker and ops paths remain separate.
  const protect = ['run', '--rm', '-i', '--network', 'none', ...owned, '--user', '0:0', ...volume(volumes['runtime-secrets'], '/protected/runtime'), ...volume(volumes['runtime-tls'], '/protected/tls'), ...bind(fixture.appSecret, '/fixture/runtime'), ...bind(fixture.appTls, '/fixture/tls'), '--entrypoint', 'sh', image, '-ec', 'sh -e -s']
  checked(protect, { input: 'cp /fixture/runtime/* /protected/runtime/; cp /fixture/tls/* /protected/tls/; chown root:10001 /protected/runtime /protected/runtime/* /protected/tls /protected/tls/*; chmod 0550 /protected/runtime /protected/tls; chmod 0440 /protected/runtime/* /protected/tls/*' })
  const appArgs = ['run', '-d', '--name', app, '--network', network, ...owned, '--read-only', '--tmpfs', '/tmp:size=128m,mode=1777', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true', '--memory', '1536m', '--cpus', '2', ...volume(volumes.media, '/var/lib/reservation/media'), '--mount', `type=volume,source=${volumes['runtime-tls']},target=/run/tls,readonly`, '--mount', `type=volume,source=${volumes['runtime-secrets']},target=/run/secrets/reservation,readonly`, '-e', 'RESERVATION_PRODUCTION_PROTECTED_FILES=true',
    '-e', `DB_URL=${dbUrl(schema)}`, '-e', 'MYSQL_USER=reservation_app', '-e', 'REDIS_HOST=redis.reservation.internal', '-e', 'REDIS_PORT=6380', '-e', 'REDIS_USERNAME=reservation_app', '-e', `KAFKA_BOOTSTRAP_SERVERS=${endpoint}`, '-e', 'KAFKA_KEYSTORE_LOCATION=file:/run/tls/reservation-kafka.p12', '-e', `JAVA_TOOL_OPTIONS=${javaTrust}`, '-e', `OAUTH2_FRONTEND_BASE_URL=${origin}`, '-e', `OAUTH2_API_ORIGIN=${origin}`, image]
  function http(path, expected, { method = 'GET', json, token } = {}) {
    const config = [`url = ${JSON.stringify(`http://127.0.0.1:8080/api/v1${path}`)}`, `request = ${JSON.stringify(method)}`, ...(json === undefined ? [] : [`header = "Content-Type: application/json"`, `data = ${JSON.stringify(JSON.stringify(json))}`]), ...(token ? [`header = ${JSON.stringify(`Authorization: Bearer ${token}`)}`] : [])].join('\n')
    const result = command(['exec', '-i', app, 'curl', '--silent', '--show-error', '--max-time', '20', '--write-out', '\n%{http_code}', '--config', '-'], { input: config })
    const i = result.stdout.lastIndexOf('\n'); const code = Number(result.stdout.slice(i + 1))
    assert.equal(result.status, 0, `HTTP transport failed (${method} ${path.split('?')[0]})`)
    assert.equal(code, expected, `${method} ${path.split('?')[0]}`)
    return i > 0 ? JSON.parse(result.stdout.slice(0, i)) : null
  }
  const readyApp = async () => eventually('production Backend health', () => http('/accommodations?page=0&size=1', 200), 150000)
  assert.match(checked(['run', '--rm', ...appArgs.slice(4), '--check-production-config']), /Production configuration validated/)
  console.log('Production runtime role and protected secret files verified against the data-stack configuration')
  try { checked(appArgs); await readyApp() } catch (error) { throw new Error(`${error.message}\n${sanitize(command(['logs', '--tail', '35', app]).stdout + command(['logs', '--tail', '35', app]).stderr)}`) }
  const date = days => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10)
  const owner = { email: 'owner-426@example.test', password: randomBytes(16).toString('hex') }
  const admin = { email: 'admin-426@example.test', password: randomBytes(16).toString('hex') }
  sensitive.push(owner.password, admin.password)
  const user = http('/members', 201, { method: 'POST', json: owner })
  const manager = http('/members', 201, { method: 'POST', json: admin })
  assert.ok(Number.isSafeInteger(user.memberId) && Number.isSafeInteger(manager.memberId))
  rootSql(`UPDATE ${schema}.members SET role='ADMIN' WHERE id=${manager.memberId};`)
  const ownerSession = http('/auth/login', 200, { method: 'POST', json: owner })
  const adminSession = http('/auth/login', 200, { method: 'POST', json: admin })
  sensitive.push(ownerSession.accessToken, ownerSession.refreshToken, adminSession.accessToken, adminSession.refreshToken)
  const adminToken = adminSession.accessToken, ownerToken = ownerSession.accessToken
  const hotel = http('/accommodations', 201, { method: 'POST', token: adminToken, json: { name: 'Secure Fixture', description: 'Synthetic', country: '대한민국', city: '서울특별시', region: '종로구', address: 'Fixture address', checkInTime: '15:00:00', checkOutTime: '11:00:00', timeZone: 'Asia/Seoul', amenities: ['PARKING'] } })
  const hotelPath = `/accommodations/${hotel.accommodationId}`
  const room = http(`${hotelPath}/rooms`, 201, { method: 'POST', token: adminToken, json: { name: 'Secure Room', capacity: 2, nightlyPrice: 10000, amenities: ['WIFI'] } })
  const roomPath = `/rooms/${room.roomId}`
  const [first, second, third, fourth] = [30, 31, 32, 33].map(date)
  for (const inventoryDate of [first, second, third]) http(`${roomPath}/inventories`, 201, { method: 'POST', token: adminToken, json: { inventoryDate, totalQuantity: 1 } })
  http(hotelPath, 200); http(roomPath, 200)
  const refreshKey = `refresh:${user.memberId}`
  const cacheKey = `reservation:cache:v2:accommodation-detail::${hotel.accommodationId}`
  assert.ok(Number(redisRead('PTTL', refreshKey)) > 0, 'Lettuce refresh must exist')
  assert.ok(Number(redisRead('PTTL', cacheKey)) > 0, 'Lettuce detail cache must exist')
  const booking = http('/reservations', 201, { method: 'POST', token: ownerToken, json: { roomId: room.roomId, guestCount: 2, checkInDate: first, checkOutDate: third, representativeGuest: { name: 'Fixture Guest', email: 'guest-426@example.test', phone: '010-0000-0000' } } })
  assert.equal(booking.status, 'CONFIRMED'); assert.equal(booking.totalAmount, 20000)
  assert.equal(redisRead('EXISTS', `reservation:lock:room:${room.roomId}`), '0', 'Redisson lock released after creation')
  const reservationId = booking.reservationId
  assert.ok(Number.isSafeInteger(reservationId))
  const count = (table, where) => Number(rootSql(`SELECT COUNT(*) FROM ${schema}.${table} WHERE ${where};`))
  const published = () => count('reservation_outbox_events', `aggregate_id=${reservationId} AND status='PUBLISHED'`)
  const pending = () => count('reservation_outbox_events', `aggregate_id=${reservationId} AND status='PENDING'`)
  const ledger = () => count('processed_reservation_events', `aggregate_id=${reservationId}`)
  await eventually('initial TLS Outbox and Consumer ledger', () => published() === 1 && ledger() === 1)
  const topicIdentity = topic => {
    const text = kafkaAdmin('kafka-topics', '--describe', '--topic', topic)
    const line = text.split(/\r?\n/).find(line => line.includes('TopicId:'))
    assert.ok(line && /PartitionCount:\s*3/.test(line), 'Expected three partitions and Topic ID')
    return line.match(/TopicId:\s*(\S+)/)[1]
  }
  const offsets = topic => kafkaAdmin('kafka-get-offsets', '--topic', topic).split(/\r?\n/).filter(line => line.startsWith(`${topic}:`)).sort()
  const groupOffsets = () => kafkaAdmin('kafka-consumer-groups', '--describe', '--group', group).split(/\r?\n/).map(line => line.trim().split(/\s+/)).filter(cols => cols[0] === group && cols[1] === source).map(cols => `${cols[2]}:${cols[3]}`).sort()
  await eventually('group committed offsets', () => groupOffsets().some(line => /:1$/.test(line)), 120000)
  const before = { source: topicIdentity(source), dlt: topicIdentity(dlt), offsets: offsets(source), dltOffsets: offsets(dlt), group: groupOffsets() }
  console.log('Production JVM MySQL, Lettuce/Redisson, Kafka producer/consumer and first reservation verified')

  compose('stop', 'kafka')
  const reservationPath = `/reservations/${reservationId}`
  http(reservationPath, 200, { method: 'PATCH', token: ownerToken, json: { checkInDate: second, checkOutDate: fourth } })
  assert.equal(http(`${reservationPath}/cancel`, 200, { method: 'PATCH', token: ownerToken }).status, 'CANCELLED')
  assert.equal(pending(), 2)
  checked(['stop', '--time', '30', app]); checked(['rm', app])
  const refreshBefore = Number(redisRead('PTTL', refreshKey))
  assert.ok(refreshBefore > 0)
  // A synthetic short-lived key exercises expiration across AOF restart, never an active Room lock.
  redisRead('SET', 'reservation:lock:room:426-expiry-probe', 'fixture', 'PX', '2000')
  compose('stop', 'mysql', 'redis'); compose('start', 'mysql', 'redis', 'kafka')
  await eventually('MySQL restart', () => rootSql('SELECT 1') === '1')
  await eventually('Redis restart', () => redisRead('PING') === 'PONG')
  await eventually('Kafka restart', () => { kafkaAdmin('kafka-topics', '--list'); return true }, 180000)
  assert.deepEqual(mountIds(), initialVolumes)
  assert.equal(rootSql(`SELECT status FROM ${schema}.reservations WHERE id=${reservationId}`), 'CANCELLED')
  assert.equal(pending(), 2); assert.equal(ledger(), 1)
  const refreshAfter = Number(redisRead('PTTL', refreshKey))
  assert.ok(refreshAfter > 0 && refreshAfter < refreshBefore)
  assert.ok(Number(redisRead('PTTL', cacheKey)) > 0, 'AOF cache retained before app starts')
  assert.equal(redisRead('PTTL', 'reservation:lock:room:426-expiry-probe'), '-2')
  assert.deepEqual({ source: topicIdentity(source), dlt: topicIdentity(dlt), offsets: offsets(source), dltOffsets: offsets(dlt), group: groupOffsets() }, before)
  assert.match(migrate(schema, 'inspect'), /MANAGED_V6/)
  checked(appArgs); await readyApp()
  const reissued = http('/auth/reissue', 200, { method: 'POST', json: { refreshToken: ownerSession.refreshToken } })
  sensitive.push(reissued.accessToken)
  assert.equal(http(reservationPath, 200, { token: reissued.accessToken }).status, 'CANCELLED')
  await eventually('pending drain after same-volume restart', () => pending() === 0 && published() === 3 && ledger() === 3, 180000)
  const order = rootSql(`SELECT event_type FROM ${schema}.processed_reservation_events WHERE aggregate_id=${reservationId} ORDER BY processed_at,id;`)
  assert.deepEqual(order.split(/\r?\n/), ['RESERVATION_CREATED', 'RESERVATION_CHANGED', 'RESERVATION_CANCELLED'])
  assert.equal(rootSql(`SELECT SUM(reserved_quantity) FROM ${schema}.room_inventories WHERE room_id=${room.roomId};`), '0')
  assert.deepEqual(offsets(dlt), before.dltOffsets)
  console.log('Same-volume restart: MySQL V6/booking, Redis Refresh/cache/expired TTL, Kafka topic IDs/offsets and pending/ledger order verified')
  // Replace the key only while this synthetic app is stopped. No DB/Redis
  // reset and no replay of reservation writes. Production uses new version dirs.
  const rotatedJwt = randomBytes(32).toString('base64')
  sensitive.push(rotatedJwt)
  checked(['stop', '--time', '30', app]); checked(['rm', app])
  checked(protect, { input: `printf '%s' '${rotatedJwt}' > /protected/runtime/JWT_SECRET` })
  assert.match(checked(['run', '--rm', ...appArgs.slice(4), '--check-production-config']), /Production configuration validated/)
  checked(appArgs); await readyApp()
  http(reservationPath, 401, { token: reissued.accessToken })
  http('/auth/reissue', 401, { method: 'POST', json: { refreshToken: ownerSession.refreshToken } })
  const rotated = http('/auth/login', 200, { method: 'POST', json: owner })
  sensitive.push(rotated.accessToken, rotated.refreshToken)
  assert.equal(http(reservationPath, 200, { token: rotated.accessToken }).status, 'CANCELLED')
  console.log('Rotated JWT via protected role file: old access/refresh rejected, new login and preserved data verified')
} catch (error) {
  if (command(['inspect', app]).status === 0) {
    // Production log format omits request bodies, credentials and tokens.
    const logs = command(['logs', '--tail', '30', app])
    console.error(sanitize(logs.stdout + logs.stderr))
  }
  throw error
} finally {
  const cleanup = []
  const appState = command(['inspect', app])
  if (appState.status === 0) {
    const [state] = JSON.parse(appState.stdout)
    if (state.Config.Labels['reservation.smoke'] === project) cleanup.push(command(['rm', '-f', app]).status === 0)
  }
  if (started) cleanup.push(command([...base, 'down', '--remove-orphans'], { timeout: 180000 }).status === 0)
  // Only this run's labeled external resources are removed; never use prune/down -v.
  const helpers = checked(['ps', '-aq', '--filter', `label=reservation.smoke=${project}`]).split(/\r?\n/).filter(Boolean)
  for (const id of helpers) cleanup.push(command(['rm', '-f', id]).status === 0)
  for (const name of createdVolumes.reverse()) {
    const [state] = JSON.parse(checked(['volume', 'inspect', name]))
    assert.equal(state.Labels['reservation.smoke'], project)
    cleanup.push(command(['volume', 'rm', name]).status === 0)
  }
  if (networkCreated) {
    const [state] = JSON.parse(checked(['network', 'inspect', network]))
    assert.equal(state.Labels['reservation.smoke'], project)
    cleanup.push(command(['network', 'rm', network]).status === 0)
  }
  rmSync(dir, { recursive: true, force: true })
  assert.ok(cleanup.every(Boolean), 'Isolated cleanup incomplete')
  console.log('Removed only this run’s labeled containers, network, volumes and synthetic credentials')
}
