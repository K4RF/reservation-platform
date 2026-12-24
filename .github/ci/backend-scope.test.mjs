import assert from 'node:assert/strict'
import test from 'node:test'
import { shouldRunBackend } from './backend-scope.mjs'

const base = 'a'.repeat(40), head = 'b'.repeat(40)
const mock = (paths, args) => {
  if (args[0] === 'rev-parse') return `${base}\n${head}\n`
  assert.deepEqual(args, ['diff', '--name-only', '--no-renames', '-z', base, 'HEAD'])
  return paths.map(path => `${path}\0`).join('')
}
const decide = (paths, overrides = {}) => shouldRunBackend({ event: 'pull_request', base, head, git: args => mock(paths, args), ...overrides })

test('documentation cleanup and independent frontend paths do not start backend workloads', () => {
  assert.equal(decide(['README.md', 'AGENTS.md', 'docs/erd/schema-migration.md', 'docs/ui/prototypes/premium-travel/screenshots/a1-1440.png', 'infra/docker/.gitkeep']), false)
  assert.equal(decide(['frontend/src/app.tsx', 'frontend/pnpm-lock.yaml']), false)
})

test('runtime, migration, fixtures, approved art and CI changes still require full checks', () => {
  for (const path of ['backend/build.gradle', 'infra/integration/compose.yaml', 'infra/observability/prometheus.yml', 'docs/erd/mysql-catalog-media-upgrade.sql', 'load-test/compose.yaml', 'frontend/src/assets/brand/home-a1-800.webp', 'portfolio/catalog-rights.json', 'scripts/integration/run.mjs', '.github/workflows/backend-ci.yml', 'new-runtime-file']) {
    assert.equal(decide(['README.md', path]), true, path)
  }
})

test('missing merge parents, failed diffs, empty changes and release callers fail open to running verification', () => {
  assert.equal(decide(['README.md'], { event: 'workflow_dispatch' }), true)
  assert.equal(decide(['README.md'], { event: 'push' }), true)
  assert.equal(decide([], { git: () => `${head}\n${base}\n` }), true)
  assert.equal(decide(['README.md'], { git: () => { throw Error('missing Git object') } }), true)
  assert.equal(decide([]), true)
  assert.equal(decide(['README.md'], { head: 'not-a-sha' }), true)
})
