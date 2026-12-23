import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { lstat, readFile, readdir } from 'node:fs/promises'
import { appendFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { inspectApprovedDeploymentPlan } from '../../portfolio/deployment-plan.mjs'

export const repository = 'K4RF/reservation-platform'
export const repositoryId = '1319113972'
export const ownerId = '77157696'
export const ref = 'refs/heads/develop'
export const candidateWorkflow = '.github/workflows/release-candidate.yml'
export const productionWorkflow = '.github/workflows/production-release.yml'
export const project = 'reservation-platform-portfolio'
export const projectNumber = '1017268158653'
export const probeAccount = `reservation-hosting-probe@${project}.iam.gserviceaccount.com`
export const expectedClaims = Object.freeze({
  repository_id: repositoryId, repository_owner_id: ownerId,
  ref, ref_type: 'branch', event_name: 'workflow_dispatch', environment: 'production',
  workflow_ref: `${repository}/${productionWorkflow}@${ref}`, runner_environment: 'github-hosted',
})
export const attributeMapping = Object.freeze({ 'google.subject': 'assertion.sub', ...Object.fromEntries(Object.keys(expectedClaims).map(key => [`attribute.${key}`, `assertion.${key}`])) })
export const attributeCondition = Object.entries(expectedClaims).map(([key, value]) => `assertion.${key} == '${value}'`).join(' && ')
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value)
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const numeric = value => typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value)

// Offline mirror of the proposed provider condition, not a JWT verifier or a
// substitute for Google's issuer/audience/signature validation.
export function permitsClaims(claims) {
  return Object.entries(expectedClaims).every(([key, value]) => claims?.[key] === value)
}

export function requireDispatch(env, workflow) {
  assert.equal(env.GITHUB_REPOSITORY, repository, 'Unexpected repository')
  assert.equal(env.GITHUB_REPOSITORY_ID, repositoryId, 'Unexpected repository ID')
  assert.equal(env.GITHUB_REPOSITORY_OWNER_ID, ownerId, 'Unexpected owner ID')
  assert.equal(env.GITHUB_REF, ref, 'Release requires develop')
  assert.equal(env.GITHUB_REF_PROTECTED, 'true', 'Release requires a protected ref')
  assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch', 'Manual dispatch required')
  assert.equal(env.GITHUB_WORKFLOW_REF, `${repository}/${workflow}@${ref}`, 'Unexpected workflow ref')
  assert.ok(sha(env.RELEASE_SHA) && env.RELEASE_SHA === env.GITHUB_SHA, 'Explicit candidate SHA must equal the dispatch SHA')
  return env.RELEASE_SHA
}

export function requireEnvironment(environment, policies) {
  assert.equal(environment?.name, 'production', 'Production environment must already exist')
  const reviewers = environment.protection_rules?.find(rule => rule.type === 'required_reviewers')
  assert.ok(reviewers?.prevent_self_review === true && reviewers.reviewers?.length > 0, 'Independent required reviewers must be configured')
  assert.deepEqual(environment.deployment_branch_policy, { protected_branches: false, custom_branch_policies: true }, 'Exact custom deployment branch policy required')
  assert.equal(policies?.total_count, 1, 'Only one deployment branch is permitted')
  assert.deepEqual(policies.branch_policies?.map(({ name, type }) => ({ name, type })), [{ name: 'develop', type: 'branch' }], 'Only develop branch (no tag/wildcard) is permitted')
}

export function requireCandidate(run, id, revision) {
  assert.ok(numeric(id) && sha(revision), 'Invalid candidate identifiers')
  assert.equal(String(run.id), id)
  assert.equal(String(run.repository?.id), repositoryId)
  assert.equal(String(run.head_repository?.id), repositoryId)
  assert.equal(run.path, candidateWorkflow)
  assert.equal(run.event, 'workflow_dispatch')
  assert.equal(run.head_branch, 'develop')
  assert.equal(run.head_sha, revision)
  assert.equal(run.status, 'completed')
  assert.equal(run.conclusion, 'success', 'Candidate and its CI must succeed')
  assert.ok(Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0)
  return `spark-${revision}-${run.run_attempt}`
}

export function requireArtifact(result, name) {
  assert.equal(result?.total_count, 1, 'Expected exactly one candidate artifact')
  const [artifact] = result.artifacts ?? []
  assert.equal(artifact?.name, name)
  assert.equal(artifact.expired, false)
  assert.ok(typeof artifact.digest === 'string' && /^sha256:[a-f0-9]{64}$/.test(artifact.digest), 'Missing immutable artifact digest')
  assert.ok(artifact.size_in_bytes > 0)
  return artifact.digest
}

export function requireWifInputs(env) {
  assert.equal(env.PRODUCTION_WIF_PROBE_APPROVED, 'true', 'Explicit IAM/probe approval is required')
  assert.equal(env.GCP_PROJECT_ID, project, 'Unexpected Hosting project')
  assert.equal(env.GCP_PROJECT_NUMBER, projectNumber, 'Unexpected Hosting project number')
  assert.equal(env.GOOGLE_SERVICE_ACCOUNT, probeAccount, 'Use the dedicated read-only Hosting probe identity')
  assert.equal(env.WIF_PROVIDER, `projects/${projectNumber}/locations/global/workloadIdentityPools/reservation-github/providers/github-production`, 'Use the reviewed dedicated provider')
}

const hash = content => createHash('sha256').update(content).digest('hex')
async function regular(path) {
  assert.ok((await lstat(path)).isFile(), 'Artifact file must be regular')
  return readFile(path)
}
async function walk(dir, prefix = '') {
  assert.ok((await lstat(dir)).isDirectory(), 'Artifact directory must not be a link')
  const files = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const name = `${prefix}${entry.name}`
    if (entry.isDirectory()) {
      assert.ok(['assets', 'pages'].includes(name), 'Unexpected artifact directory')
      files.push(...await walk(join(dir, entry.name), `${name}/`))
    } else {
      assert.ok(entry.isFile(), 'Artifact may not contain links')
      files.push(name)
    }
  }
  return files.sort()
}

export async function verifyStaticArtifact(root, artifact, revision, expectedManifest) {
  assert.ok(sha(revision) && digest(expectedManifest), 'Explicit approved manifest required')
  assert.ok((await lstat(artifact)).isDirectory(), 'Artifact root must be a directory')
  assert.deepEqual((await readdir(artifact)).sort(), ['dist', 'plan.json'])
  const plan = JSON.parse(await regular(join(artifact, 'plan.json')))
  const local = await inspectApprovedDeploymentPlan(root)
  assert.deepEqual(plan, { revision, ...local }, 'Candidate plan must equal the freshly rebuilt exact source')
  assert.equal(plan.manifestSha256, expectedManifest, 'Candidate manifest differs from explicit approval')
  assert.deepEqual(await walk(join(artifact, 'dist')), local.files.map(file => file.path).sort())
  for (const file of local.files) {
    const bytes = await regular(join(artifact, 'dist', ...file.path.split('/')))
    assert.equal(bytes.length, file.bytes)
    assert.equal(hash(bytes), file.sha256, 'Artifact content differs from release plan')
  }
  return expectedManifest
}

async function github(endpoint, env) {
  assert.ok(env.GH_TOKEN, 'Read-only GitHub token required')
  const response = await fetch(`https://api.github.com/repos/${repository}/${endpoint}`, {
    headers: { Authorization: `Bearer ${env.GH_TOKEN}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2026-03-10' },
    redirect: 'error', signal: AbortSignal.timeout(15000),
  })
  assert.ok(response.ok, `GitHub read-only gate failed (${response.status})`)
  return response.json()
}

async function checkTip(env, workflow) {
  const revision = requireDispatch(env, workflow)
  const tip = await github('git/ref/heads/develop', env)
  assert.equal(tip.object?.sha, revision, 'Develop changed; dispatch a new candidate')
  return revision
}

async function productionGate(env) {
  const revision = await checkTip(env, productionWorkflow)
  const environment = await github('environments/production', env)
  const policies = await github('environments/production/deployment-branch-policies?per_page=100', env)
  requireEnvironment(environment, policies)
  assert.ok(digest(env.RELEASE_MANIFEST), 'Explicit manifest required')
  assert.ok(numeric(env.CANDIDATE_RUN_ID), 'Explicit candidate run ID required')
  const run = await github(`actions/runs/${env.CANDIDATE_RUN_ID}`, env)
  const name = requireCandidate(run, env.CANDIDATE_RUN_ID, revision)
  const artifact = await github(`actions/runs/${env.CANDIDATE_RUN_ID}/artifacts?name=${name}&per_page=100`, env)
  const artifactDigest = requireArtifact(artifact, name)
  return { name, artifactDigest }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const mode = process.argv[2]
  const env = process.env
  const root = fileURLToPath(new URL('../../', import.meta.url))
  try {
    if (mode === 'candidate') {
      await checkTip(env, candidateWorkflow)
      assert.ok(['spark-static', 'dynamic-candidate'].includes(env.RELEASE_TRACK))
      assert.ok(!env.RELEASE_MANIFEST || (env.RELEASE_TRACK === 'spark-static' && digest(env.RELEASE_MANIFEST)))
      console.log('Manual protected-develop candidate gate passed (no Cloud permissions)')
    } else if (mode === 'production') {
      const result = await productionGate(env)
      assert.ok(env.GITHUB_OUTPUT)
      appendFileSync(env.GITHUB_OUTPUT, `artifact_name=${result.name}\nartifact_digest=${result.artifactDigest}\n`)
      console.log(`Approved candidate artifact identity checked: ${result.artifactDigest}`)
    } else if (mode === 'wif') {
      const result = await productionGate(env)
      assert.equal(result.artifactDigest, env.APPROVED_ARTIFACT_DIGEST, 'Approved artifact digest changed since the eligibility check')
      requireWifInputs(env)
      console.log('Production protection, candidate and read-only WIF inputs checked')
    } else if (mode === 'verify-static') {
      await verifyStaticArtifact(root, env.RELEASE_ARTIFACT_DIR, env.RELEASE_SHA, env.RELEASE_MANIFEST)
      console.log('Exact static artifact, approved manifest and source verified')
    } else if (mode === 'policy') {
      console.log(JSON.stringify({ issuer: 'https://token.actions.githubusercontent.com/', attributeMapping, attributeCondition, repositoryId, ownerId, probeAccount, productionEnvironment: 'production', principalSet: `principalSet://iam.googleapis.com/projects/${projectNumber}/locations/global/workloadIdentityPools/reservation-github/attribute.repository_id/${repositoryId}`, impersonationRole: 'roles/iam.workloadIdentityUser', probeRole: 'roles/firebasehosting.viewer', apply: false }, null, 2))
    } else throw new Error('Expected candidate, production, verify-static, wif or policy')
  } catch (error) {
    // Never print remote response bodies, token-bearing URLs or assertion values.
    console.error(`Release guard refused: ${error.code === 'ERR_ASSERTION' ? 'policy or artifact mismatch' : 'verification error'}`)
    process.exitCode = 1
  }
}
