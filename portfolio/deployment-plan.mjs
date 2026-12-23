import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, readFile, readdir, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { auditStaticRights } from './rights-audit.mjs'

export const site = 'reservation-platform-portfolio'
export const emulatorProject = `demo-${site}`
export const rewrites = [
  { source: '/explore', destination: '/pages/explore.html' },
  { source: '/stays/tide-house', destination: '/pages/tide-house.html' },
  { source: '/stays/pine-house', destination: '/pages/pine-house.html' },
  { source: '/stays/courtyard-stay', destination: '/pages/courtyard-stay.html' },
]
export const assetNames = [
  'courtyard.webp', 'explore.js', 'home-a1-1600.webp', 'home-a1-800.webp',
  'pine-house.webp', 'style.css', 'tide-court.webp', 'tide-room.webp',
]
export const deployableFiles = [
  'index.html', '404.html', ...rewrites.map(({ destination }) => destination.slice(1)),
  ...assetNames.map(name => `assets/${name}`),
].sort()

const expectedPolicy = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

async function regularFile(path) {
  assert.ok((await lstat(path)).isFile(), 'Expected a regular file, not a path redirect')
  return readFile(path)
}

// Fail closed on any change to the approved static routing, headers, scope or target.
// New routes/assets require explicit allowlist and test review, not a wildcard rewrite.
export async function inspectDeploymentPlan(repository) {
  const root = await realpath(repository)
  const config = await regularFile(join(root, 'firebase.json'))
  const targets = await regularFile(join(root, '.firebaserc'))
  assert.ok(isDeepStrictEqual(JSON.parse(targets), { projects: { default: site } }), 'Unexpected Firebase project aliases')
  assert.ok(isDeepStrictEqual(JSON.parse(config), {
    hosting: {
      site,
      public: 'portfolio/dist',
      ignore: ['**/.*', '**/node_modules/**', '**/*.map'],
      trailingSlash: false,
      rewrites,
      headers: [
        {
          source: '**',
          headers: [
            { key: 'Content-Security-Policy', value: expectedPolicy },
            { key: 'X-Content-Type-Options', value: 'nosniff' },
            { key: 'Referrer-Policy', value: 'no-referrer' },
          ],
        },
        { source: '/assets/*.webp', headers: [{ key: 'Cache-Control', value: 'public, max-age=86400' }] },
      ],
    },
    emulators: { hosting: { host: '127.0.0.1', port: 5095 }, ui: { enabled: false } },
  }), 'Unapproved Firebase Hosting configuration')

  const dist = join(root, 'portfolio', 'dist')
  assert.ok((await lstat(dist)).isDirectory() && await realpath(dist) === dist, 'Build directory must not be a link')
  const paths = []
  async function walk(directory, prefix = '') {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = `${prefix}${entry.name}`
      if (entry.isDirectory()) {
        assert.ok(['assets', 'pages'].includes(path), `Unexpected build directory: ${path}`)
        await walk(join(directory, entry.name), `${path}/`)
      } else {
        assert.ok(entry.isFile(), `Unexpected build entry: ${path}`)
        paths.push(path)
      }
    }
  }
  await walk(dist)
  assert.deepEqual(paths.sort(), deployableFiles, 'Unexpected deployable files')

  const files = []
  for (const path of deployableFiles) {
    const content = await regularFile(join(dist, ...path.split('/')))
    files.push({ path, bytes: content.byteLength, sha256: sha256(content) })
  }
  const totalBytes = files.reduce((total, file) => total + file.bytes, 0)
  const manifestSha256 = sha256(files.map(file => `${file.path} ${file.sha256}\n`).join(''))
  return {
    schemaVersion: 1,
    mode: 'spark-static',
    deploy: false,
    requiresSeparateApproval: true,
    target: { projectId: site, siteId: site, origin: `https://${site}.web.app` },
    emulator: { projectId: emulatorProject, host: '127.0.0.1', port: 5095 },
    requiredBillingEnabled: false,
    configSha256: sha256(config),
    targetsSha256: sha256(targets),
    manifestSha256,
    fileCount: files.length,
    totalBytes,
    files,
  }
}

function git(root, args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
  assert.equal(result.status, 0, 'Git revision check failed')
  return result.stdout.trim()
}

// Release callers use the approved variant; the structural inspector above
// remains useful for synthetic routing tests without pretending they are public.
export async function inspectApprovedDeploymentPlan(repository) {
  const plan = await inspectDeploymentPlan(repository)
  return { ...plan, catalogRights: await auditStaticRights(repository, plan) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = fileURLToPath(new URL('../', import.meta.url))
  const args = process.argv.slice(2)
  assert.ok(args.length === 0 || (args.length === 2 && args[0] === '--expect-manifest' && /^[0-9a-f]{64}$/.test(args[1])), 'Expected optional --expect-manifest <sha256>')
  const revision = git(root, ['rev-parse', 'HEAD'])
  // Never associate modified build inputs with an unrelated Git revision.
  const inputs = ['portfolio', 'firebase.json', '.firebaserc', 'frontend/src/assets/brand/home-a1-800.webp', 'frontend/src/assets/brand/home-a1-1600.webp']
  assert.equal(git(root, ['status', '--porcelain', '--untracked-files=all', '--', ...inputs]), '', 'Commit portfolio build inputs before generating a release plan')
  // Rebuild the dedicated ignored directory, so a leftover dist cannot be attributed to HEAD.
  const build = spawnSync(process.execPath, [join(root, 'portfolio', 'build.mjs')], { cwd: root, encoding: 'utf8' })
  assert.equal(build.status, 0, 'Static portfolio build failed')
  assert.equal(git(root, ['status', '--porcelain', '--untracked-files=all', '--', ...inputs]), '', 'Portfolio inputs changed during the build')
  assert.equal(git(root, ['rev-parse', 'HEAD']), revision, 'Git revision changed during the build')
  const plan = await inspectApprovedDeploymentPlan(root)
  if (args.length) assert.equal(plan.manifestSha256, args[1], 'Expected release manifest does not match')
  console.log(JSON.stringify({ revision, ...plan }, null, 2))
}
