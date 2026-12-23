import assert from 'node:assert/strict'

// No production adapter exists. Tests exercise ordering and refusal using
// injected mock operations; this never invokes Docker, SQL or Cloud APIs.
export async function rehearseRelease(plan, operations) {
  assert.equal(plan.approved, true, 'Release review required')
  assert.match(plan.candidateDigest, /^sha256:[a-f0-9]{64}$/)
  assert.match(plan.previousDigest, /^sha256:[a-f0-9]{64}$/)
  assert.notEqual(plan.candidateDigest, plan.previousDigest)
  const steps = []
  const run = async name => { steps.push(name); await operations[name]() }
  let schemaMayHaveChanged = false
  let candidateMayBeRunning = false
  try {
    await run('configCheck')
    await run('verifyBackup')
    if (plan.migrationRequired) {
      assert.equal(plan.migrationApproved, true, 'Separate migration approval required')
      await run('quiesce')
      // A failed MySQL DDL may have committed: do not assume rollback.
      schemaMayHaveChanged = true
      await run('migrateOnce')
      await run('verifySchema')
    }
    candidateMayBeRunning = true
    await run('startCandidate')
    await run('smoke')
    return { outcome: 'verified', steps }
  } catch {
    if (schemaMayHaveChanged || candidateMayBeRunning) {
      await run('stopWrites')
      if (candidateMayBeRunning && !schemaMayHaveChanged && plan.schemaCompatible === true && plan.eventCompatible === true && plan.mediaCompatible === true && plan.dataCompatible === true) {
        try {
          await run('rollbackPrevious'); await run('smokePrevious')
          return { outcome: 'rolled-back', steps }
        } catch {
          await run('stopWrites')
          return { outcome: 'recovery-required', steps }
        }
      }
      return { outcome: 'recovery-required', steps }
    }
    return { outcome: 'blocked', steps }
  }
}
