import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { deployableFiles, inspectDeploymentPlan, site } from './deployment-plan.mjs'

const originalConfig = await readFile(new URL('../firebase.json', import.meta.url))
const originalTargets = await readFile(new URL('../.firebaserc', import.meta.url))

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'reservation-425-plan-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'firebase.json'), originalConfig)
  await writeFile(join(root, '.firebaserc'), originalTargets)
  const dist = join(root, 'portfolio', 'dist')
  for (const file of deployableFiles) {
    const path = join(dist, ...file.split('/'))
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, `synthetic ${file}`)
  }
  return { root, dist }
}

test('exact static project, file set and deterministic content/config hashes', async t => {
  const { root, dist } = await fixture(t)
  const before = await inspectDeploymentPlan(root)
  assert.deepEqual(before, await inspectDeploymentPlan(root))
  assert.equal(before.target.projectId, site)
  assert.equal(before.deploy, false)
  assert.equal(before.requiredBillingEnabled, false)
  assert.equal(before.fileCount, 14)
  await writeFile(join(dist, 'index.html'), 'modified synthetic html')
  const after = await inspectDeploymentPlan(root)
  assert.notEqual(before.manifestSha256, after.manifestSha256)
  assert.equal(before.configSha256, after.configSha256)
})

for (const [name, change] of [
  ['different Hosting site', config => { config.hosting.site = 'different-project' }],
  ['dynamic rewrite', config => { config.hosting.rewrites.push({ source: '/api/**', run: { serviceId: 'backend', region: 'us-central1' } }) }],
  ['wildcard SPA rewrite', config => { config.hosting.rewrites.push({ source: '**', destination: '/index.html' }) }],
  ['unexpected deploy hook', config => { config.hosting.predeploy = ['echo unsafe'] }],
  ['external connection in CSP', config => { config.hosting.headers[0].headers[0].value = "connect-src '*'" }],
  ['emulator published outside loopback', config => { config.emulators.hosting.host = '0.0.0.0' }],
]) {
  test(`rejects ${name}`, async t => {
    const { root } = await fixture(t)
    const config = JSON.parse(originalConfig)
    change(config)
    await writeFile(join(root, 'firebase.json'), JSON.stringify(config))
    await assert.rejects(inspectDeploymentPlan(root), /Unapproved Firebase Hosting configuration/)
  })
}

test('rejects alternate Firebase project alias', async t => {
  const { root } = await fixture(t)
  await writeFile(join(root, '.firebaserc'), JSON.stringify({ projects: { default: site, alternate: 'unapproved' } }))
  await assert.rejects(inspectDeploymentPlan(root), /Unexpected Firebase project aliases/)
})

test('rejects unexpected artifact even when Hosting ignore might hide it', async t => {
  const { root, dist } = await fixture(t)
  await writeFile(join(dist, '.env'), 'synthetic non-secret fixture')
  await assert.rejects(inspectDeploymentPlan(root), /Unexpected deployable files/)
})

test('rejects unexpected empty directories', async t => {
  const { root, dist } = await fixture(t)
  await mkdir(join(dist, 'private'))
  await assert.rejects(inspectDeploymentPlan(root), /Unexpected build directory/)
})

test('rejects redirected artifacts', async t => {
  const { root, dist } = await fixture(t)
  const path = join(dist, 'index.html')
  await rm(path)
  try {
    await symlink(join(root, 'firebase.json'), path, 'file')
  } catch (error) {
    if (error.code === 'EPERM' || error.code === 'EACCES') return t.skip('Symbolic links unavailable on this host')
    throw error
  }
  await assert.rejects(inspectDeploymentPlan(root), /Unexpected build entry/)
})

test('rejects a redirected build directory (including Windows junctions)', async t => {
  const { root, dist } = await fixture(t)
  const other = join(root, 'elsewhere')
  await mkdir(other)
  await rm(dist, { recursive: true })
  try {
    await symlink(other, dist, process.platform === 'win32' ? 'junction' : 'dir')
  } catch (error) {
    if (error.code === 'EPERM' || error.code === 'EACCES') return t.skip('Directory links unavailable on this host')
    throw error
  }
  await assert.rejects(inspectDeploymentPlan(root), /Build directory must not be a link/)
})
