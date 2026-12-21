import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const openssl = process.env.OPENSSL ?? (process.platform === 'win32' ? 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe' : 'openssl')
const hex = () => randomBytes(24).toString('hex')
const hash = text => createHash('sha256').update(text).digest('hex')

function tool(exe, args, cwd, env = {}) {
  const result = spawnSync(exe, args, { cwd, env: { ...process.env, ...env }, encoding: 'utf8', timeout: 60000 })
  assert.equal(result.status, 0, `${exe} ${args[0]} failed; check local fixture tool availability`)
}

function directory(root, name) {
  const path = join(root, name)
  mkdirSync(path, { mode: 0o755 })
  return path
}

function file(dir, name, value) {
  // Only randomly generated, short-lived synthetic fixtures are written here.
  // Docker UIDs on Linux must be able to read the mounted fixture files.
  const path = join(dir, name)
  writeFileSync(path, value, { mode: 0o644 })
  chmodSync(path, 0o644)
}

function copy(source, target) {
  copyFileSync(source, target)
  chmodSync(target, 0o644)
}

export function createDataFixture(root, templateRoot) {
  chmodSync(root, 0o755)
  const ca = directory(root, 'private-ca')
  const mysql = directory(root, 'mysql')
  const redis = directory(root, 'redis')
  const kafka = directory(root, 'kafka')
  const appTls = directory(root, 'app-tls')
  const appSecret = directory(root, 'app-secret')
  const migration = directory(root, 'migration')
  const sqlApp = directory(root, 'sql-app')
  const redisApp = directory(root, 'redis-app')
  const redisOps = directory(root, 'redis-ops')
  const kafkaAdmin = directory(root, 'kafka-admin')
  const kafkaApp = directory(root, 'kafka-app')
  const kafkaDenied = directory(root, 'kafka-denied')
  const kafkaNoClient = directory(root, 'kafka-no-client')
  const passwords = { root: hex(), mysql: hex(), migration: hex(), redis: hex(), redisOps: hex(), broker: hex(), app: hex(), admin: hex(), denied: hex(), trust: hex() }
  const jwt = randomBytes(32).toString('base64')

  tool(openssl, ['req', '-new', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-sha256', '-subj', '/CN=reservation-426-ephemeral-ca', '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign', '-keyout', 'ca-key.pem', '-out', 'ca.pem'], ca)
  const caPem = join(ca, 'ca.pem')
  function certificate(name, dns, client) {
    const work = directory(ca, name)
    const usage = client && dns.length ? 'serverAuth,clientAuth' : client ? 'clientAuth' : 'serverAuth'
    file(work, 'extensions.cnf', `basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=${usage}\n${dns.length ? `subjectAltName=${dns.map(value => `DNS:${value}`).join(',')}\n` : ''}`)
    tool(openssl, ['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-subj', `/CN=${name}`, '-keyout', 'key.pem', '-out', 'request.pem'], work)
    tool(openssl, ['x509', '-req', '-in', 'request.pem', '-CA', '../ca.pem', '-CAkey', '../ca-key.pem', '-set_serial', `0x${randomBytes(16).toString('hex')}`, '-days', '2', '-sha256', '-extfile', 'extensions.cnf', '-out', 'cert.pem'], work)
    return work
  }
  function server(dest, host) {
    const work = certificate(host, [host], false)
    copy(caPem, join(dest, 'ca.pem'))
    copy(join(work, 'cert.pem'), join(dest, 'server.pem'))
    copy(join(work, 'key.pem'), join(dest, 'server-key.pem'))
  }
  server(mysql, 'mysql.reservation.internal')
  server(redis, 'redis.reservation.internal')

  const pkcs = (name, dns, password, dest, filename) => {
    const work = certificate(name, dns, true)
    tool(openssl, ['pkcs12', '-export', '-inkey', 'key.pem', '-in', 'cert.pem', '-certfile', '../ca.pem', '-name', name, '-out', 'client.p12', '-passout', 'env:RP_FIXTURE_STORE_PASSWORD'], work, { RP_FIXTURE_STORE_PASSWORD: password })
    copy(join(work, 'client.p12'), join(dest, filename))
  }
  pkcs('reservation-broker', ['kafka.reservation.internal', 'localhost'], passwords.broker, kafka, 'broker.p12')
  pkcs('reservation-app', [], passwords.app, appTls, 'reservation-kafka.p12')
  pkcs('reservation-admin', [], passwords.admin, kafkaAdmin, 'client.p12')
  pkcs('reservation-denied', [], passwords.denied, kafkaDenied, 'client.p12')
  copy(join(appTls, 'reservation-kafka.p12'), join(kafkaApp, 'client.p12'))

  tool('keytool', ['-importcert', '-noprompt', '-alias', 'reservation-426-ca', '-file', 'ca.pem', '-keystore', 'truststore.p12', '-storetype', 'PKCS12', '-storepass:env', 'RP_FIXTURE_STORE_PASSWORD'], ca, { RP_FIXTURE_STORE_PASSWORD: passwords.trust })
  // Public CA-only JKS, using the conventional non-secret Java truststore password.
  // Private-key PKCS12 passwords remain random, separate and mounted.
  tool('keytool', ['-importcert', '-noprompt', '-alias', 'reservation-426-ca', '-file', 'ca.pem', '-keystore', 'truststore.jks', '-storetype', 'JKS', '-storepass', 'changeit'], ca)
  for (const dir of [kafka, kafkaAdmin, kafkaApp, kafkaDenied, kafkaNoClient]) copy(join(ca, 'truststore.p12'), join(dir, 'truststore.p12'))
  copy(join(ca, 'truststore.jks'), join(appTls, 'truststore.jks'))
  for (const dir of [migration, sqlApp, redisApp, redisOps]) copy(caPem, join(dir, 'ca.pem'))

  const kafkaClient = (dir, password) => file(dir, 'client.properties', [
    'security.protocol=SSL', 'ssl.endpoint.identification.algorithm=https', 'ssl.truststore.type=PKCS12',
    'ssl.truststore.location=/run/client/truststore.p12', `ssl.truststore.password=${passwords.trust}`,
    ...(password ? ['ssl.keystore.type=PKCS12', 'ssl.keystore.location=/run/client/client.p12', `ssl.keystore.password=${password}`, `ssl.key.password=${password}`] : []),
    'request.timeout.ms=5000', 'default.api.timeout.ms=15000', '',
  ].join('\n'))
  kafkaClient(kafkaAdmin, passwords.admin)
  kafkaClient(kafkaApp, passwords.app)
  kafkaClient(kafkaDenied, passwords.denied)
  kafkaClient(kafkaNoClient, null)

  const render = (name, values) => {
    let text = readFileSync(join(templateRoot, name), 'utf8')
    for (const [key, value] of Object.entries(values)) text = text.replaceAll(`{{${key}}}`, value)
    assert.ok(!text.includes('{{'), `Unresolved fixture template ${name}`)
    return text
  }
  file(mysql, 'root-password', passwords.root)
  file(migration, 'password', passwords.migration)
  file(sqlApp, 'password', passwords.mysql)
  file(redisApp, 'password', passwords.redis)
  file(redisOps, 'password', passwords.redisOps)
  file(redis, 'users.acl', render('redis.acl.example', { APP_PASSWORD_SHA256: hash(passwords.redis), OPS_PASSWORD_SHA256: hash(passwords.redisOps) }))
  file(kafka, 'server.properties', render('kafka.server.properties.example', { BROKER_PASSWORD: passwords.broker, TRUSTSTORE_PASSWORD: passwords.trust }))
  const googleId = `123456789-${hex()}.apps.googleusercontent.com`
  const googleSecret = hex()
  for (const [name, value] of Object.entries({ MYSQL_PASSWORD: passwords.mysql, REDIS_PASSWORD: passwords.redis, KAFKA_KEYSTORE_PASSWORD: passwords.app, JWT_SECRET: jwt, GOOGLE_CLIENT_ID: googleId, GOOGLE_CLIENT_SECRET: googleSecret })) file(appSecret, name, value)
  return { mysql, redis, kafka, appTls, appSecret, migration, sqlApp, redisApp, redisOps, kafkaAdmin, kafkaApp, kafkaDenied, kafkaNoClient,
    render, passwords, sensitive: [...Object.values(passwords), jwt, googleId, googleSecret] }
}
