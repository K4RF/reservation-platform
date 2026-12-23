import assert from 'node:assert/strict'
import test from 'node:test'
import { cp, mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inspectApprovedDeploymentPlan } from '../../portfolio/deployment-plan.mjs'
import { attributeCondition, attributeMapping, candidateWorkflow, expectedClaims, ownerId, permitsClaims, probeAccount, project, projectNumber, ref, repository, repositoryId, requireArtifact, requireCandidate, requireDispatch, requireEnvironment, requireWifInputs, verifyStaticArtifact } from './release-guard.mjs'

const revision = 'a'.repeat(40)
const sha256 = 'f'.repeat(64)
const context = { GITHUB_REPOSITORY: repository, GITHUB_REPOSITORY_ID: repositoryId, GITHUB_REPOSITORY_OWNER_ID: ownerId, GITHUB_REF: ref, GITHUB_REF_PROTECTED: 'true', GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_WORKFLOW_REF: `${repository}/${candidateWorkflow}@${ref}`, RELEASE_SHA: revision, GITHUB_SHA: revision }

test('manual release gate pins repository, branch, workflow and SHA', () => {
  assert.equal(requireDispatch(context, candidateWorkflow), revision)
  for (const [key, input] of Object.entries({ GITHUB_REPOSITORY: 'fork/reservation-platform', GITHUB_REPOSITORY_ID: '2', GITHUB_REPOSITORY_OWNER_ID: '3', GITHUB_REF: 'refs/heads/feature', GITHUB_REF_PROTECTED: 'false', GITHUB_EVENT_NAME: 'pull_request', GITHUB_WORKFLOW_REF: 'another-workflow.yml', RELEASE_SHA: 'b'.repeat(40), GITHUB_SHA: 'c'.repeat(40) })) {
    assert.throws(() => requireDispatch({ ...context, [key]: input }, candidateWorkflow))
  }
})

test('OIDC provider candidate policy uses stable IDs, exact ref/workflow, independent environment and event', () => {
  assert.equal(permitsClaims(expectedClaims), true)
  for (const [key, value] of Object.entries(expectedClaims)) {
    assert.equal(permitsClaims({ ...expectedClaims, [key]: `wrong-${value}` }), false, key)
    const missing = { ...expectedClaims }; delete missing[key]
    assert.equal(permitsClaims(missing), false, key)
    assert.equal(attributeMapping[`attribute.${key}`], `assertion.${key}`)
    assert.ok(attributeCondition.includes(`assertion.${key} == '${value}'`))
  }
  assert.equal(permitsClaims({ ...expectedClaims, event_name: 'pull_request_target' }), false)
  assert.equal(permitsClaims({ ...expectedClaims, ref: 'refs/tags/v1.0.0' }), false)
})

test('environment must already exist and require independent reviewers and only exact develop branch', () => {
  const env = { name: 'production', protection_rules: [{ type: 'required_reviewers', prevent_self_review: true, reviewers: [{ type: 'User', reviewer: { id: 42 } }] }], deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } }
  const policies = { total_count: 1, branch_policies: [{ name: 'develop', type: 'branch' }] }
  requireEnvironment(env, policies)
  for (const rejected of [null, { ...env, protection_rules: [] }, { ...env, protection_rules: [{ ...env.protection_rules[0], prevent_self_review: false }] }, { ...env, deployment_branch_policy: null }]) assert.throws(() => requireEnvironment(rejected, policies))
  for (const rejected of [{ total_count: 0 }, { total_count: 2, branch_policies: [policies.branch_policies[0], { name: '*', type: 'branch' }] }, { total_count: 1, branch_policies: [{ name: 'develop', type: 'tag' }] }]) assert.throws(() => requireEnvironment(env, rejected))
})

test('only a successful exact manual run and one immutable unexpired static artifact can proceed', () => {
  const run = { id: 123, repository: { id: Number(repositoryId) }, head_repository: { id: Number(repositoryId) }, path: candidateWorkflow, event: 'workflow_dispatch', head_branch: 'develop', head_sha: revision, status: 'completed', conclusion: 'success', run_attempt: 2 }
  const name = requireCandidate(run, '123', revision)
  assert.equal(name, `spark-${revision}-2`)
  for (const [key, value] of Object.entries({ id: 124, repository: { id: 2 }, head_repository: { id: 2 }, path: 'other.yml', event: 'pull_request', head_branch: 'feature', head_sha: 'b'.repeat(40), status: 'queued', conclusion: 'failure', run_attempt: 0 })) assert.throws(() => requireCandidate({ ...run, [key]: value }, '123', revision))
  const artifact = { name, expired: false, digest: `sha256:${sha256}`, size_in_bytes: 100 }
  assert.equal(requireArtifact({ total_count: 1, artifacts: [artifact] }, name), artifact.digest)
  for (const rejected of [{ total_count: 0, artifacts: [] }, { total_count: 1, artifacts: [{ ...artifact, expired: true }] }, { total_count: 1, artifacts: [{ ...artifact, digest: '' }] }, { total_count: 1, artifacts: [{ ...artifact, name: 'dynamic' }] }]) assert.throws(() => requireArtifact(rejected, name))
})

test('probe uses only the pinned project, dedicated identity and provider', () => {
  const settings = { PRODUCTION_WIF_PROBE_APPROVED: 'true', GCP_PROJECT_ID: project, GCP_PROJECT_NUMBER: projectNumber, GOOGLE_SERVICE_ACCOUNT: probeAccount, WIF_PROVIDER: `projects/${projectNumber}/locations/global/workloadIdentityPools/reservation-github/providers/github-production` }
  requireWifInputs(settings)
  for (const key of Object.keys(settings)) assert.throws(() => requireWifInputs({ ...settings, [key]: 'other' }))
})

test('static release verifies exact bytes, manifest, revision and rejects extras/tampering', async () => {
  const root = fileURLToPath(new URL('../../', import.meta.url))
  const local = await inspectApprovedDeploymentPlan(root)
  const temp = await mkdtemp(join(tmpdir(), 'reservation-429-artifact-'))
  try {
    await cp(join(root, 'portfolio/dist'), join(temp, 'dist'), { recursive: true })
    await writeFile(join(temp, 'plan.json'), JSON.stringify({ revision, ...local }))
    assert.equal(await verifyStaticArtifact(root, temp, revision, local.manifestSha256), local.manifestSha256)
    await assert.rejects(() => verifyStaticArtifact(root, temp, revision, sha256))
    await assert.rejects(() => verifyStaticArtifact(root, temp, 'b'.repeat(40), local.manifestSha256))
    await writeFile(join(temp, 'plan.json'), JSON.stringify({ revision, ...local, catalogRights: { ...local.catalogRights, rightsSha256: sha256 } }))
    await assert.rejects(() => verifyStaticArtifact(root, temp, revision, local.manifestSha256))
    await writeFile(join(temp, 'plan.json'), JSON.stringify({ revision, ...local }))
    const path = join(temp, 'dist', 'index.html')
    const original = await readFile(path)
    await writeFile(path, Buffer.concat([original, Buffer.from('tampered')]))
    await assert.rejects(() => verifyStaticArtifact(root, temp, revision, local.manifestSha256))
    await writeFile(path, original)
    await mkdir(join(temp, 'dist', 'extra'))
    await assert.rejects(() => verifyStaticArtifact(root, temp, revision, local.manifestSha256))
  } finally { await rm(temp, { recursive: true, force: true }) }
})
