import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { inspectDeploymentPlan } from './deployment-plan.mjs'
import { auditStaticRights, readSnapshotRights, validateSnapshotRights } from './rights-audit.mjs'
import { stays } from './catalog-snapshot.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
test('exact approved static assets and self-authored text have matching evidence and no dynamic authority', async () => {
  const plan = await inspectDeploymentPlan(root)
  const proof = await auditStaticRights(root, plan)
  assert.equal(proof.fictionalStays, 3)
  assert.equal(proof.photoFiles, 6)
  assert.equal(proof.dynamicPublishable, false)
  assert.equal(proof.manifestSha256, plan.manifestSha256)
})

test('supplier relabel, dynamic authority, changed fictional text, unknown or mismatched image are refused', async () => {
  const { review } = await readSnapshotRights(root)
  for (const mutate of [
    v => { v.dynamicPublishable = true },
    v => { v.publishable = true },
    v => { v.classification = 'liteapi' },
    v => { v.externalProviders.liteapi = 'allowed' },
    v => { v.externalProviders.tourapi = 'allowed' },
    v => { v.approvedRelease = 'new-unapproved' },
    v => { v.assets[0].owner = 'tide-house:room' },
    v => { v.assets[0].source = 'portfolio/assets/tide-room.webp' },
    v => { v.assets[0].license = 'CC_BY_4_0' },
    v => { v.assets[0].scope = 'dynamic' },
    v => { v.assets[0].generationId = v.assets[3].generationId },
    v => { v.assets[0].file = v.assets[1].file },
    v => { v.assets[0].extra = 'unused' },
  ]) {
    const changed = structuredClone(review); mutate(changed)
    assert.throws(() => validateSnapshotRights(changed))
  }
  const copy = structuredClone(stays); copy[0].description = 'unreviewed copy'
  assert.throws(() => validateSnapshotRights(review, copy))
  const plan = await inspectDeploymentPlan(root)
  await assert.rejects(auditStaticRights(root, { ...plan, manifestSha256: '0'.repeat(64) }))
  const changed = structuredClone(plan); changed.files.find(file => file.path === 'assets/pine-house.webp').sha256 = '0'.repeat(64)
  await assert.rejects(auditStaticRights(root, changed))
})
