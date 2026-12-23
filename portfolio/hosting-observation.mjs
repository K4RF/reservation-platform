import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { site } from './deployment-plan.mjs'
import { evaluateUsage } from './usage-review.mjs'

const hosting = 'https://firebasehosting.googleapis.com/v1beta1'
const monitoring = 'https://monitoring.googleapis.com/v3'
const billing = 'https://cloudbilling.googleapis.com/v1'
const metricPrefix = 'firebasehosting.googleapis.com/'
const approvedRelease = '1797522376532000'
const approvedVersion = '4e146fa9ce259bc3'

function idFrom(name, prefix) {
  return typeof name === 'string' && name.startsWith(prefix) && /^[a-zA-Z0-9-]+$/.test(name.slice(prefix.length))
    ? name.slice(prefix.length)
    : null
}

function latestMetric(body, domain) {
  if (body?.nextPageToken || body?.timeSeries?.length !== 1) return null
  const series = body.timeSeries[0]
  const labels = series.resource?.labels
  if (labels?.project_id !== site || labels.site_name !== site || labels.domain_name !== domain) return null
  const point = series.points?.[0]
  const raw = point?.value?.int64Value
  if (typeof raw !== 'string' || !/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) return null
  return { bytes: Number(raw), at: point.interval?.endTime }
}

function pair(used, limit) {
  return used && limit
    ? { usedBytes: used.bytes, limitBytes: limit.bytes, sampleAt: used.at, limitSampleAt: limit.at }
    : null
}

// The caller supplies a short-lived local read credential, never a repository
// secret. Fixed endpoints, GET only, redirects refused, no response payload logs.
export async function observeHosting({ accessToken, fetcher = fetch, now = Date.now(), periodConfirmed = false }) {
  assert.ok(
    typeof accessToken === 'string' && accessToken.length > 0 && !/\s/.test(accessToken),
    'Provide a local access token via stdin',
  )
  const observedAt = new Date(now).toISOString()
  async function get(url) {
    try {
      const response = await fetcher(url, {
        method: 'GET',
        redirect: 'error',
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(15000),
      })
      if (!response.ok) {
        await response.body?.cancel()
        return null
      }
      return await response.json()
    } catch {
      return null
    }
  }
  const sites = await get(`${hosting}/projects/${site}/sites?pageSize=100`)
  const oneSite =
    !sites?.nextPageToken && sites?.sites?.length === 1 && sites.sites[0].name === `projects/${site}/sites/${site}`
  const bill = await get(`${billing}/projects/${site}/billingInfo`)
  const releases = await get(`${hosting}/sites/${site}/channels/live/releases?pageSize=100`)
  const liveChannel = await get(`${hosting}/projects/${site}/sites/${site}/channels/live`)
  const history =
    releases?.releases?.map((release) => ({
      id:
        idFrom(release.name, `sites/${site}/channels/live/releases/`) ??
        idFrom(release.name, `sites/${site}/releases/`),
      version: idFrom(release.version?.name, `sites/${site}/versions/`),
      finalized: release.version?.status === 'FINALIZED',
    })) ?? []
  const historyComplete = !releases?.nextPageToken && history.length > 0 && history.every((r) => r.id && r.version)
  const approvedRetained =
    historyComplete && history.some((r) => r.id === approvedRelease && r.version === approvedVersion && r.finalized)
  const currentRelease = liveChannel?.release
  const currentId =
    idFrom(currentRelease?.name, `projects/${site}/sites/${site}/channels/live/releases/`) ??
    idFrom(currentRelease?.name, `sites/${site}/channels/live/releases/`)
  const currentVersion =
    idFrom(currentRelease?.version?.name, `projects/${site}/sites/${site}/versions/`) ??
    idFrom(currentRelease?.version?.name, `sites/${site}/versions/`)
  const currentApproved =
    approvedRetained &&
    liveChannel?.name === `projects/${site}/sites/${site}/channels/live` &&
    currentId === approvedRelease &&
    currentVersion === approvedVersion &&
    currentRelease?.version?.status === 'FINALIZED'

  async function metric(name, domain) {
    const query = new URLSearchParams({
      filter: `metric.type = "${metricPrefix}${name}"`,
      'interval.startTime': new Date(now - 48 * 3600000).toISOString(),
      'interval.endTime': observedAt,
      pageSize: '100',
    })
    return latestMetric(await get(`${monitoring}/projects/${site}/timeSeries?${query}`), domain)
  }
  const [storage, storageLimit, transfer, transferLimit] = oneSite
    ? await Promise.all([
        metric('storage/total_bytes', site),
        metric('storage/limit', site),
        metric('network/monthly_sent', `${site}.web.app`),
        metric('network/monthly_sent_limit', `${site}.web.app`),
      ])
    : [null, null, null, null]
  const snapshot = {
    projectId: site,
    siteId: site,
    observedAt,
    billingEnabled: bill?.billingEnabled,
    billingLinked: typeof bill?.billingAccountName === 'string' ? bill.billingAccountName !== '' : undefined,
    periodConfirmed,
    storage: pair(storage, storageLimit),
    transfer: pair(transfer, transferLimit),
  }
  const usage = evaluateUsage(snapshot, now)
  return {
    usage,
    oneSite: !!oneSite,
    historyComplete: !!historyComplete,
    currentApproved: !!currentApproved,
    approvedRetained: !!approvedRetained,
    currentRelease: { id: currentId, version: currentVersion },
    releases: historyComplete ? history : [],
    status: oneSite && currentApproved && usage.status === 'WITHIN_REVIEWED_LIMITS' ? 'OBSERVED' : 'HOLD',
    deploy: false,
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    assert.deepEqual(
      process.argv.slice(2),
      ['--confirm-current-period'],
      'Review the current Hosting usage period in Console before invoking',
    )
    assert.ok(
      !process.stdin.isTTY,
      'Pipe a local short-lived access token; never print it or pass it as a CLI argument',
    )
    let token = ''
    for await (const chunk of process.stdin) {
      token += chunk
      assert.ok(token.length <= 8192, 'Unexpected credential input')
    }
    const result = await observeHosting({ accessToken: token.trim(), periodConfirmed: true })
    console.log(JSON.stringify(result, null, 2))
    if (result.status === 'HOLD') process.exitCode = 1
  } catch {
    console.error('Hosting observation unavailable; HOLD. No cloud changes attempted.')
    process.exitCode = 1
  }
}
