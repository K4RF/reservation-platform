import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { stays } from './catalog-snapshot.mjs'

const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const scope = 'existing-static-release-only'
const approvedManifest = 'c573d4ea24296714e96a00093e31bbb982e5e2ff2ad4607631c7825cafcf93e9'
const snapshotHash = 'bc1919ed40ac25722653b20bf20a6bee47d7c6a4ab561a378d531fc408b22792'
const assets = new Map([
  ['home-a1-800.webp', ['frontend/src/assets/brand/home-a1-800.webp', 'decorative-hero', 'exec-de9d8c38-b052-441e-a1bc-2c77d3e7f98b', 'AI-generated brand decoration']],
  ['home-a1-1600.webp', ['frontend/src/assets/brand/home-a1-1600.webp', 'decorative-hero', 'exec-de9d8c38-b052-441e-a1bc-2c77d3e7f98b', 'AI-generated brand decoration']],
  ['tide-court.webp', ['portfolio/assets/tide-court.webp', 'tide-house:stay', 'exec-c064278f-97df-4cdc-a9c2-da2fa04935fd', 'AI-generated fictional stay']],
  ['tide-room.webp', ['portfolio/assets/tide-room.webp', 'tide-house:room', 'exec-bb3e6c23-879f-474a-b69f-e0826b4906b2', 'AI-generated fictional room']],
  ['pine-house.webp', ['portfolio/assets/pine-house.webp', 'pine-house:stay', 'exec-05dee33b-49fe-4f65-a52e-ca6e34c47d09', 'AI-generated fictional stay']],
  ['courtyard.webp', ['portfolio/assets/courtyard.webp', 'courtyard-stay:stay', 'exec-ee868a4e-377a-450e-bcf7-c75381f63a53', 'AI-generated fictional stay']],
])

// Exact previously approved release, not a general license determination or
// a mechanism that can promote an external/publishable:false dataset.
export function validateSnapshotRights(review, snapshot = stays) {
  assert.deepEqual(Object.keys(review).sort(), ['approvalBasis', 'approvedHostingVersion', 'approvedRelease', 'approvedScope', 'assets', 'classification', 'datasetId', 'dynamicPublishable', 'externalProviders', 'manifestSha256', 'publicNotice', 'retentionPolicy', 'snapshotSha256', 'textOwner', 'textSource', 'version'])
  assert.equal(review.version, 1)
  assert.equal(review.datasetId, 'reservation-fictional-portfolio-v1')
  assert.equal(review.classification, 'self-authored-fictional-static')
  assert.equal(review.approvedScope, scope)
  assert.equal(review.approvedRelease, '1797522376532000')
  assert.equal(review.approvedHostingVersion, '4e146fa9ce259bc3')
  assert.equal(review.approvalBasis, 'docs/operations/firebase-portfolio.md#첫-공개-기록-432')
  assert.equal(review.textSource, 'portfolio/catalog-snapshot.mjs')
  assert.equal(review.textOwner, 'Reservation Platform project-authored fictional copy')
  assert.equal(review.publicNotice, '가상 숙소 · AI 생성 이미지 · 실예약을 받지 않는 포트폴리오')
  assert.equal(review.retentionPolicy, 'Keep the reviewed static revision and prior release reference; stop display and reassess on withdrawal or changed bytes.')
  assert.equal(review.dynamicPublishable, false, 'Dynamic publication must remain blocked')
  assert.deepEqual(review.externalProviders, { liteapi: 'blocked', tourapi: 'blocked' })
  assert.equal(review.manifestSha256, approvedManifest, 'New static revision requires rights review')
  assert.equal(review.snapshotSha256, snapshotHash)
  assert.equal(digest(JSON.stringify(snapshot)), snapshotHash, 'Fictional text snapshot changed; review before publication')
  assert.equal(review.assets?.length, assets.size)
  const seen = new Set()
  for (const asset of review.assets) {
    assert.ok(assets.has(asset.file) && !seen.has(asset.file), 'Unknown or duplicate public photo')
    seen.add(asset.file)
    assert.deepEqual([asset.source, asset.owner, asset.generationId, asset.attribution], assets.get(asset.file), 'Photo provenance or fictional owner differs')
    assert.equal(asset.scope, scope)
    assert.equal(asset.license, 'not-claimed')
    assert.match(asset.sha256, /^[a-f0-9]{64}$/)
    assert.deepEqual(Object.keys(asset).sort(), ['attribution', 'file', 'generationId', 'license', 'owner', 'scope', 'sha256', 'source'])
  }
  return review
}

async function regular(root, relative) {
  const path = join(root, ...relative.split('/'))
  const stat = await lstat(path)
  assert.ok(stat.isFile() && stat.nlink === 1 && await realpath(path) === path, 'Expected reviewed regular source file')
  return readFile(path)
}

export async function readSnapshotRights(repository) {
  const root = await realpath(repository)
  const bytes = await regular(root, 'portfolio/catalog-rights.json')
  const review = validateSnapshotRights(JSON.parse(bytes))
  for (const asset of review.assets) assert.equal(digest(await regular(root, asset.source)), asset.sha256, 'Source image bytes differ')
  return { review, rightsSha256: digest(bytes) }
}

export async function auditStaticRights(repository, plan) {
  const { review, rightsSha256 } = await readSnapshotRights(repository)
  assert.equal(plan.manifestSha256, approvedManifest, 'Static output does not match reviewed release; obtain new approval')
  assert.equal(plan.target?.siteId, 'reservation-platform-portfolio')
  assert.equal(plan.deploy, false)
  const photos = plan.files.filter(file => /\.webp$/.test(file.path))
  assert.equal(photos.length, assets.size)
  for (const asset of review.assets) assert.equal(photos.find(file => file.path === `assets/${asset.file}`)?.sha256, asset.sha256, 'Published image did not match reviewed source')
  return { datasetId: review.datasetId, approvedScope: scope, snapshotSha256: snapshotHash, rightsSha256, manifestSha256: approvedManifest, fictionalStays: stays.length, photoFiles: assets.size, dynamicPublishable: false }
}
