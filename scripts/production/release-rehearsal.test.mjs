import assert from 'node:assert/strict'
import test from 'node:test'
import { rehearseRelease } from './release-rehearsal.mjs'

const base = { approved: true, candidateDigest: `sha256:${'a'.repeat(64)}`, previousDigest: `sha256:${'b'.repeat(64)}`, migrationRequired: false, migrationApproved: false, schemaCompatible: true, eventCompatible: true, mediaCompatible: true, dataCompatible: true }
function fixtures(...failures) {
  const calls = []
  const operations = Object.fromEntries(['configCheck', 'verifyBackup', 'quiesce', 'migrateOnce', 'verifySchema', 'startCandidate', 'smoke', 'stopWrites', 'rollbackPrevious', 'smokePrevious'].map(name => [name, async () => { calls.push(name); if (failures.includes(name)) throw new Error('mock failure') }]))
  return { calls, operations }
}

test('approved release performs config and backup before candidate smoke', async () => {
  const { calls, operations } = fixtures()
  assert.equal((await rehearseRelease(base, operations)).outcome, 'verified')
  assert.deepEqual(calls, ['configCheck', 'verifyBackup', 'startCandidate', 'smoke'])
})
test('unapproved deploy or migration never writes', async () => {
  const { calls, operations } = fixtures()
  await assert.rejects(() => rehearseRelease({ ...base, approved: false }, operations))
  assert.deepEqual(calls, [])
  assert.equal((await rehearseRelease({ ...base, migrationRequired: true }, operations)).outcome, 'blocked')
  assert.deepEqual(calls, ['configCheck', 'verifyBackup'])
})
test('config and backup failure prevent start/migration', async () => {
  for (const stage of ['configCheck', 'verifyBackup']) {
    const { calls, operations } = fixtures(stage)
    assert.equal((await rehearseRelease({ ...base, migrationRequired: true, migrationApproved: true }, operations)).outcome, 'blocked')
    assert.ok(!calls.includes('migrateOnce') && !calls.includes('startCandidate'))
  }
})
test('separate approved migration is performed once before candidate start', async () => {
  const { calls, operations } = fixtures()
  assert.equal((await rehearseRelease({ ...base, migrationRequired: true, migrationApproved: true }, operations)).outcome, 'verified')
  assert.deepEqual(calls, ['configCheck', 'verifyBackup', 'quiesce', 'migrateOnce', 'verifySchema', 'startCandidate', 'smoke'])
})
test('failed or possibly committed DDL never triggers automatic retry or image rollback', async () => {
  for (const stage of ['migrateOnce', 'verifySchema', 'smoke']) {
    const { calls, operations } = fixtures(stage)
    assert.equal((await rehearseRelease({ ...base, migrationRequired: true, migrationApproved: true }, operations)).outcome, 'recovery-required')
    assert.equal(calls.filter(name => name === 'migrateOnce').length, 1)
    assert.ok(calls.includes('stopWrites') && !calls.includes('rollbackPrevious'))
  }
})
test('smoke failure permits a prior digest only if every compatibility gate is proven', async () => {
  const { calls, operations } = fixtures('smoke')
  assert.equal((await rehearseRelease(base, operations)).outcome, 'rolled-back')
  assert.deepEqual(calls.slice(-3), ['stopWrites', 'rollbackPrevious', 'smokePrevious'])
  for (const key of ['schemaCompatible', 'eventCompatible', 'mediaCompatible', 'dataCompatible']) {
    const f = fixtures('smoke')
    assert.equal((await rehearseRelease({ ...base, [key]: false }, f.operations)).outcome, 'recovery-required')
    assert.ok(!f.calls.includes('rollbackPrevious'))
  }
})
test('failed rollback smoke stops writes again instead of replaying writes', async () => {
  const { calls, operations } = fixtures('smoke', 'smokePrevious')
  assert.equal((await rehearseRelease(base, operations)).outcome, 'recovery-required')
  assert.deepEqual(calls.slice(-4), ['stopWrites', 'rollbackPrevious', 'smokePrevious', 'stopWrites'])
})
