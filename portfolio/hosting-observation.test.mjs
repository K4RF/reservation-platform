import assert from 'node:assert/strict'
import test from 'node:test'
import { site } from './deployment-plan.mjs'
import { evaluateUsage } from './usage-review.mjs'
import { observeHosting } from './hosting-observation.mjs'

const now = Date.parse('2026-12-23T14:00:00Z')
const sampleAt = '2026-12-23T08:00:00Z'
const sample = { usedBytes: 10, limitBytes: 100, sampleAt, limitSampleAt: sampleAt }
const baseline = {
  projectId: site,
  siteId: site,
  observedAt: sampleAt,
  billingEnabled: false,
  billingLinked: false,
  periodConfirmed: true,
  storage: sample,
  transfer: sample,
}

test('quota review warns at 80%, blocks at exhaustion and never authorizes deploy', () => {
  assert.equal(evaluateUsage(baseline, now).status, 'WITHIN_REVIEWED_LIMITS')
  for (const [usedBytes, status] of [
    [80, 'NEAR_LIMIT'],
    [100, 'LIMIT_REACHED'],
    [200, 'LIMIT_REACHED'],
  ]) {
    const result = evaluateUsage({ ...baseline, transfer: { ...sample, usedBytes } }, now)
    assert.equal(result.transfer.status, status)
    assert.equal(result.status, 'HOLD')
    assert.equal(result.allowDeploy, false)
  }
  assert.equal(evaluateUsage({ ...baseline, billingLinked: true }, now).status, 'HOLD')
  assert.equal(evaluateUsage({ ...baseline, billingEnabled: true }, now).billing, 'BILLING_LINKED')
})

test('missing, stale, invalid, ambiguous period and mismatched project are not zero', () => {
  for (const transfer of [
    null,
    { ...sample, sampleAt: '2026-12-21T08:00:00Z' },
    { ...sample, sampleAt: '2026-12-24T08:00:00Z' },
    { ...sample, usedBytes: -1 },
    { ...sample, limitBytes: 0 },
    { ...sample, limitSampleAt: null },
  ]) {
    const result = evaluateUsage({ ...baseline, transfer }, now)
    assert.equal(result.transfer.status, 'NO_DATA')
    assert.equal(result.status, 'HOLD')
  }
  assert.equal(evaluateUsage({ ...baseline, periodConfirmed: false }, now).transfer.status, 'NO_DATA')
  assert.equal(evaluateUsage({ ...baseline, billingEnabled: undefined }, now).billing, 'NO_DATA')
  assert.throws(() => evaluateUsage({ ...baseline, projectId: 'different-project' }, now))
})

const release = {
  name: `sites/${site}/channels/live/releases/1797522376532000`,
  version: { name: `sites/${site}/versions/4e146fa9ce259bc3`, status: 'FINALIZED' },
  releaseUser: { email: 'never-export@example.invalid' },
}

function fakeApi(change = () => undefined) {
  const calls = []
  const fetcher = async (target, options) => {
    const url = new URL(target)
    calls.push(url.href)
    assert.equal(options.method, 'GET')
    assert.equal(options.redirect, 'error')
    assert.equal(options.headers.Authorization, 'Bearer fixture-token')
    let body
    if (url.pathname.endsWith('/billingInfo')) body = { billingEnabled: false, billingAccountName: '' }
    else if (url.pathname.endsWith('/sites')) body = { sites: [{ name: `projects/${site}/sites/${site}` }] }
    else if (url.pathname.endsWith('/releases')) body = { releases: [release] }
    else if (url.pathname.endsWith('/channels/live'))
      body = {
        name: `projects/${site}/sites/${site}/channels/live`,
        release: {
          ...release,
          name: `projects/${site}/${release.name}`,
          version: { ...release.version, name: `projects/${site}/${release.version.name}` },
        },
      }
    else {
      assert.equal(url.host, 'monitoring.googleapis.com')
      const filter = url.searchParams.get('filter')
      assert.ok(filter.startsWith('metric.type = "firebasehosting.googleapis.com/'))
      body = {
        timeSeries: [
          {
            resource: {
              labels: {
                project_id: site,
                site_name: site,
                domain_name: filter.includes('/storage/') ? site : `${site}.web.app`,
              },
            },
            points: [
              { interval: { endTime: sampleAt }, value: { int64Value: filter.includes('limit') ? '100' : '10' } },
            ],
          },
        ],
      }
    }
    const modified = change(url, body)
    return modified instanceof Response ? modified : Response.json(modified ?? body)
  }
  return { calls, run: () => observeHosting({ accessToken: 'fixture-token', fetcher, now, periodConfirmed: true }) }
}

test('read-only observation pins project, gauges and approved live version; no raw account or token in report', async () => {
  const api = fakeApi()
  const result = await api.run()
  assert.equal(result.status, 'OBSERVED')
  assert.equal(result.approvedRetained, true)
  assert.equal(result.currentApproved, true)
  assert.equal(result.deploy, false)
  assert.equal(api.calls.length, 8)
  assert.doesNotMatch(JSON.stringify(result), /fixture-token|never-export/)
})

test('API errors, additional sites, incomplete pages, mislabeled metrics and release drift hold', async () => {
  for (const change of [
    (url, body) => (url.pathname.endsWith('/sites') ? { sites: [...body.sites, { name: 'another-site' }] } : undefined),
    (url, body) => (url.pathname.endsWith('/sites') ? { ...body, nextPageToken: 'next' } : undefined),
    (url) => (url.pathname.endsWith('/billingInfo') ? new Response(null, { status: 403 }) : undefined),
    (url, body) => (url.pathname.endsWith('/timeSeries') ? { ...body, nextPageToken: 'next' } : undefined),
    (url, body) =>
      url.pathname.endsWith('/timeSeries') ? { timeSeries: [...body.timeSeries, ...body.timeSeries] } : undefined,
    (url, body) =>
      url.pathname.endsWith('/timeSeries')
        ? { timeSeries: [{ ...body.timeSeries[0], resource: { labels: { project_id: 'other' } } }] }
        : undefined,
    (url) =>
      url.pathname.endsWith('/releases')
        ? {
            releases: [{ ...release, version: { ...release.version, name: `sites/${site}/versions/another-version` } }],
          }
        : undefined,
    (url, body) =>
      url.pathname.endsWith('/channels/live')
        ? {
            ...body,
            release: { ...body.release, name: `projects/${site}/sites/${site}/channels/live/releases/new-release` },
          }
        : undefined,
    (url, body) => (url.pathname.endsWith('/releases') ? { ...body, nextPageToken: 'next' } : undefined),
  ])
    assert.equal((await fakeApi(change).run()).status, 'HOLD')
})
