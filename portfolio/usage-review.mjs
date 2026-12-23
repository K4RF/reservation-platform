import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { site } from './deployment-plan.mjs'

const dayMs = 24 * 60 * 60 * 1000
export const warningFraction = 0.8

function fresh(value, now) {
  const time = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(time) && time <= now && now - time <= dayMs
}

// Only numeric, dated project-level observations; never infer zero usage from
// a missing chart or confuse the uncompressed build size with billed storage.
function assess(sample, now) {
  if (
    !sample ||
    !fresh(sample.sampleAt, now) ||
    !fresh(sample.limitSampleAt, now) ||
    !Number.isSafeInteger(sample.usedBytes) ||
    sample.usedBytes < 0 ||
    !Number.isSafeInteger(sample.limitBytes) ||
    sample.limitBytes <= 0
  )
    return { status: 'NO_DATA' }
  const fraction = sample.usedBytes / sample.limitBytes
  return {
    status: fraction >= 1 ? 'LIMIT_REACHED' : fraction >= warningFraction ? 'NEAR_LIMIT' : 'OK',
    usedBytes: sample.usedBytes,
    limitBytes: sample.limitBytes,
    utilizationPercent: Math.round(fraction * 10000) / 100,
    sampleAt: sample.sampleAt,
    limitSampleAt: sample.limitSampleAt,
  }
}

export function evaluateUsage(snapshot, now = Date.now()) {
  assert.equal(snapshot?.projectId, site, 'Unexpected project')
  assert.equal(snapshot?.siteId, site, 'Unexpected site')
  assert.ok(Number.isFinite(now), 'Invalid evaluation clock')
  const billing =
    snapshot.billingEnabled === true || snapshot.billingLinked === true
      ? 'BILLING_LINKED'
      : fresh(snapshot.observedAt, now) && snapshot.billingEnabled === false && snapshot.billingLinked === false
        ? 'SPARK_UNLINKED'
        : 'NO_DATA'
  // The provider monthly gauge's period may lag/reset; require a separately
  // reviewed period marker instead of pooling series/domains or extrapolating.
  const transfer = snapshot.periodConfirmed === true ? assess(snapshot.transfer, now) : { status: 'NO_DATA' }
  const storage = assess(snapshot.storage, now)
  const safe = billing === 'SPARK_UNLINKED' && transfer.status === 'OK' && storage.status === 'OK'
  return {
    projectId: site,
    checkedAt: new Date(now).toISOString(),
    billing,
    storage,
    transfer,
    status: safe ? 'WITHIN_REVIEWED_LIMITS' : 'HOLD',
    allowDeploy: false,
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [input, ...rest] = process.argv.slice(2)
  assert.ok(input && rest.length === 0, 'Usage: node portfolio/usage-review.mjs <local-aggregate-json>')
  try {
    const result = evaluateUsage(JSON.parse(await readFile(input, 'utf8')))
    console.log(JSON.stringify(result, null, 2))
    if (result.status === 'HOLD') process.exitCode = 1
  } catch {
    console.error('Usage review unavailable or wrong target; HOLD (no deployment authorization).')
    process.exitCode = 1
  }
}
