import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const image = process.argv[2] ?? 'reservation-427-backend:amd64'
const project = `reservation-427-secrets-${randomBytes(6).toString('hex')}`
const label = `reservation.secret-smoke=${project}`
const roles = ['runtime', 'tls', 'scrape', 'migration', 'management']
const volumes = Object.fromEntries(roles.map(role => [role, `${project}-${role}`]))
const generated = () => randomBytes(24).toString('hex')
const secrets = {
  MYSQL_PASSWORD: generated(), REDIS_PASSWORD: generated(), JWT_SECRET: randomBytes(32).toString('base64'),
  GOOGLE_CLIENT_SECRET: generated(), KAFKA_KEYSTORE_PASSWORD: generated(),
}
const nextJwt = randomBytes(32).toString('base64')
const caPassword = generated(), migration = generated(), management = generated(), scrape = generated(), override = generated()
const sensitive = [...Object.values(secrets), nextJwt, caPassword, migration, management, scrape, override]
const created = []
const command = (args, input) => spawnSync('docker', args, { cwd: root, encoding: 'utf8', input, timeout: 90000, maxBuffer: 8 * 1024 * 1024 })
function checked(args, input) {
  const result = command(args, input)
  assert.equal(result.status, 0, `Docker ${args[0]} failed (${result.status})`)
  return result.stdout.trim()
}
function checkOutput(result, expected, message) {
  const output = (result.stdout ?? '') + (result.stderr ?? '')
  assert.ok(sensitive.every(value => !output.includes(value)), 'Secret appeared in process output')
  assert.ok(expected.test(output), message)
}
const mount = (role, target, readonly = true) => ['--mount', `type=volume,source=${volumes[role]},target=${target}${readonly ? ',readonly' : ''}`]
const context = JSON.parse(checked(['context', 'inspect']))[0]
for (const endpoint of [context.Endpoints.docker.Host, process.env.DOCKER_HOST].filter(Boolean)) assert.match(endpoint, /^(?:npipe:\/\/|unix:\/\/)/)
assert.equal(checked(['info', '--format', '{{.OSType}}']), 'linux')
const [info] = JSON.parse(checked(['image', 'inspect', image]))
assert.equal(info.Config.User, '10001:10001')
assert.equal(info.Architecture, 'amd64')
assert.ok(info.Config.Env.every(entry => !/^(?:MYSQL_PASSWORD|REDIS_PASSWORD|JWT_SECRET|GOOGLE_CLIENT_SECRET|KAFKA_KEYSTORE_PASSWORD)=/.test(entry)))
const helper = script => checked(['run', '--rm', '-i', '--network', 'none', '--label', label, '--user', '0:0',
  ...roles.flatMap(role => mount(role, `/fixture/${role}`, false)), '--entrypoint', '/bin/sh', image, '-ec', 'sh -e -s'], script)
const javaTrust = '-Djavax.net.ssl.trustStore=/run/tls/truststore.jks -Djavax.net.ssl.trustStoreType=JKS -Djavax.net.ssl.trustStorePassword=changeit'
const standard = {
  RESERVATION_PRODUCTION_PROTECTED_FILES: 'true', DB_URL: 'jdbc:mysql://mysql.reservation.internal:3306/catalog?sslMode=VERIFY_IDENTITY',
  MYSQL_USER: 'reservation_app', REDIS_HOST: 'redis.reservation.internal', REDIS_PORT: '6380', REDIS_USERNAME: 'reservation_app',
  KAFKA_BOOTSTRAP_SERVERS: 'kafka.reservation.internal:9092', KAFKA_KEYSTORE_LOCATION: 'file:/run/tls/reservation-kafka.p12',
  GOOGLE_CLIENT_ID: `123456789-${generated()}.apps.googleusercontent.com`, OAUTH2_FRONTEND_BASE_URL: 'https://booking.reservation.example.org',
  OAUTH2_API_ORIGIN: 'https://booking.reservation.example.org', JAVA_TOOL_OPTIONS: javaTrust,
}
function runConfig({ settings = {}, runtimeReadonly = true, user, scrapeEnabled = false } = {}) {
  return command(['run', '--rm', '--network', 'none', '--label', label, '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true',
    '--tmpfs', '/tmp:size=32m,mode=1777', '--tmpfs', '/var/lib/reservation/media:size=16m,mode=0770,uid=10001,gid=10001',
    ...(user ? ['--user', user] : []), ...mount('runtime', '/run/secrets/reservation', runtimeReadonly), ...mount('tls', '/run/tls'),
    ...(scrapeEnabled ? mount('scrape', '/run/secrets/observability') : []),
    ...Object.entries({ ...standard, ...(scrapeEnabled ? { RESERVATION_OBSERVABILITY_ENABLED: 'true', RESERVATION_OBSERVABILITY_PORT: '9091', RESERVATION_SCRAPE_PASSWORD_FILE: '/run/secrets/observability/scrape-password' } : {}), ...settings }).flatMap(([key, value]) => ['-e', `${key}=${value}`]),
    image, '--check-production-config'])
}
function accepts(label, options) {
  const result = runConfig(options)
  checkOutput(result, /Production configuration validated \(no service connections\)/, `${label}: config check did not succeed`)
  assert.equal(result.status, 0, label)
  console.log(`PASS ${label}`)
}
function rejects(label, options, reason = /Invalid production setting reservation\.production\.protected-files/) {
  const result = runConfig(options)
  assert.ok(result.status !== null && result.status !== 0, `${label}: config check unexpectedly succeeded or timed out`)
  checkOutput(result, reason, `${label}: expected safe production diagnostic`)
  console.log(`PASS ${label}`)
}

try {
  for (const name of Object.values(volumes)) {
    assert.notEqual(command(['volume', 'inspect', name]).status, 0)
    checked(['volume', 'create', '--label', label, name]); created.push(name)
  }
  // Seed only the randomly named Linux volumes with synthetic credentials. No
  // host file chmod emulation on Windows, real credentials, or shared volumes.
  helper(`
    umask 077
    ${Object.entries(secrets).map(([name, value]) => `printf '%s' '${value}' > /fixture/runtime/${name}`).join('\n')}
    printf '%s' '${scrape}' > /fixture/scrape/scrape-password
    printf '%s' '${migration}' > /fixture/migration/MIGRATION_DB_PASSWORD
    printf '%s' '${management}' > /fixture/management/grafana-password
    export CA_PW='${caPassword}' CLIENT_PW='${secrets.KAFKA_KEYSTORE_PASSWORD}'
    keytool -genkeypair -alias fixture-ca -keyalg EC -dname CN=fixture-ca -ext bc=ca:true -ext ku=keyCertSign,cRLSign -validity 2 -storetype PKCS12 -keystore /tmp/ca.p12 -storepass:env CA_PW
    keytool -exportcert -alias fixture-ca -keystore /tmp/ca.p12 -storepass:env CA_PW -file /tmp/ca.der
    keytool -importcert -noprompt -alias fixture-ca -file /tmp/ca.der -keystore /fixture/tls/truststore.jks -storetype JKS -storepass changeit
    keytool -genkeypair -alias fixture-app -keyalg EC -dname CN=fixture-app -ext eku=clientAuth -validity 2 -storetype PKCS12 -keystore /fixture/tls/reservation-kafka.p12 -storepass:env CLIENT_PW
    for role in runtime tls scrape migration management; do
      chown root:10001 /fixture/$role /fixture/$role/*
      chmod 0550 /fixture/$role
      chmod 0440 /fixture/$role/*
    done
    test "$(stat -c '%u:%g:%a' /fixture/runtime/JWT_SECRET)" = '0:10001:440'
    test "$(stat -c '%u:%g:%a' /fixture/migration/MIGRATION_DB_PASSWORD)" = '0:10001:440'
    test "$(stat -c '%u:%g:%a' /fixture/management/grafana-password)" = '0:10001:440'
  `)
  accepts('runtime UID/GID, protected configtree, CA trust and Kafka key')
  accepts('separate loopback observability credential', { scrapeEnabled: true })
  rejects('writable runtime mount refused', { runtimeReadonly: false })
  rejects('inline secret override refused', { settings: { JWT_SECRET: override } }, /Invalid production setting (?:reservation\.production\.protected-files|jwt\.secret)/)
  rejects('migration environment refused', { settings: { MIGRATION_DB_PASSWORD: migration } })
  rejects('Grafana environment refused', { settings: { GF_SECURITY_ADMIN_PASSWORD: management } })
  rejects('Hikari password override refused', { settings: { SPRING_DATASOURCE_HIKARI_PASSWORD: override } })
  rejects('wrong CA trust location refused', { settings: { JAVA_TOOL_OPTIONS: javaTrust.replace('/run/tls/truststore.jks', '/tmp/unknown.jks') } })
  helper('chmod 0444 /fixture/runtime/JWT_SECRET')
  rejects('world-readable secret refused')
  helper('chmod 0440 /fixture/runtime/JWT_SECRET; chown 10001:10001 /fixture/runtime/JWT_SECRET')
  rejects('runtime-owned secret refused')
  helper('chown root:10001 /fixture/runtime/JWT_SECRET; cp /fixture/migration/MIGRATION_DB_PASSWORD /fixture/runtime/MIGRATION_DB_PASSWORD; chown root:10001 /fixture/runtime/MIGRATION_DB_PASSWORD; chmod 0440 /fixture/runtime/MIGRATION_DB_PASSWORD')
  rejects('migration secret in runtime tree refused')
  helper('rm /fixture/runtime/MIGRATION_DB_PASSWORD; cp /fixture/management/grafana-password /fixture/runtime/grafana-password; chown root:10001 /fixture/runtime/grafana-password; chmod 0440 /fixture/runtime/grafana-password')
  rejects('management secret in runtime tree refused')
  helper('rm /fixture/runtime/grafana-password; ln -s /fixture/runtime/JWT_SECRET /fixture/runtime/linked-secret')
  rejects('unexpected symlink refused')
  helper('rm /fixture/runtime/linked-secret; rm /fixture/runtime/REDIS_PASSWORD')
  rejects('missing mandatory secret refused', {}, /Invalid production setting spring\.data\.redis\.password/)
  helper(`printf '%s' '${secrets.REDIS_PASSWORD}' > /fixture/runtime/REDIS_PASSWORD; chown root:10001 /fixture/runtime/REDIS_PASSWORD; chmod 0440 /fixture/runtime/REDIS_PASSWORD; printf '%s' 'changeme' > /fixture/runtime/MYSQL_PASSWORD`)
  rejects('development value refused', {}, /Invalid production setting spring\.datasource\.password/)
  helper(`printf '%s' '${secrets.MYSQL_PASSWORD}' > /fixture/runtime/MYSQL_PASSWORD; printf '%s' '${override}' > /fixture/runtime/KAFKA_KEYSTORE_PASSWORD`)
  rejects('wrong PKCS12 password refused', {}, /Invalid production setting spring\.kafka\.ssl\.key-store-location/)
  helper(`printf '%s' '${secrets.KAFKA_KEYSTORE_PASSWORD}' > /fixture/runtime/KAFKA_KEYSTORE_PASSWORD; printf '%s' '${secrets.MYSQL_PASSWORD}' > /fixture/runtime/REDIS_PASSWORD`)
  rejects('reused runtime credentials refused')
  helper(`printf '%s' '${secrets.REDIS_PASSWORD}' > /fixture/runtime/REDIS_PASSWORD; cp /fixture/tls/reservation-kafka.p12 /fixture/management/fixture-key-backup; rm /fixture/tls/reservation-kafka.p12; export CLIENT_PW='${secrets.KAFKA_KEYSTORE_PASSWORD}'; keytool -genkeypair -alias expired-app -keyalg EC -dname CN=expired-app -ext eku=clientAuth -startdate '2020/01/01 00:00:00' -validity 1 -storetype PKCS12 -keystore /fixture/tls/reservation-kafka.p12 -storepass:env CLIENT_PW; chown root:10001 /fixture/tls/reservation-kafka.p12; chmod 0440 /fixture/tls/reservation-kafka.p12`)
  rejects('expired Kafka certificate refused', {}, /Invalid production setting spring\.kafka\.ssl\.key-store-location/)
  helper(`cp /fixture/management/fixture-key-backup /fixture/tls/reservation-kafka.p12; rm /fixture/management/fixture-key-backup; mv /fixture/tls/truststore.jks /tmp/old.jks; printf '%s' 'invalid CA store' > /fixture/tls/truststore.jks; chown root:10001 /fixture/tls/truststore.jks; chmod 0440 /fixture/tls/truststore.jks; cp /tmp/old.jks /fixture/management/fixture-trust-backup`)
  rejects('malformed CA store refused')
  helper(`cp /fixture/management/fixture-trust-backup /fixture/tls/truststore.jks; rm /fixture/management/fixture-trust-backup; chown root:10001 /fixture/tls/truststore.jks; chmod 0440 /fixture/tls/truststore.jks; printf '%s' '${nextJwt}' > /fixture/runtime/JWT_SECRET`)
  accepts('new protected JWT version loaded after container replacement')
  console.log('Protected-file checks passed without leaking synthetic values or accessing real services')
} finally {
  // A killed Docker CLI can leave a helper behind. Remove only containers
  // carrying this run's unpredictable ownership label before its volumes.
  const helpers = checked(['ps', '-aq', '--filter', `label=${label}`]).split(/\r?\n/).filter(Boolean)
  for (const id of helpers) {
    const [container] = JSON.parse(checked(['inspect', id]))
    assert.equal(container.Config.Labels['reservation.secret-smoke'], project)
    checked(['rm', '-f', id])
  }
  for (const name of created.reverse()) {
    const [volume] = JSON.parse(checked(['volume', 'inspect', name]))
    assert.equal(volume.Labels['reservation.secret-smoke'], project)
    checked(['volume', 'rm', name])
  }
}
