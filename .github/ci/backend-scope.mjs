import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const sha = /^[a-f0-9]{40}$/

function isNonBackendPath(path) {
  // The catalog drill verifies the public Hero bytes, even though they live in frontend/.
  if (/^frontend\/src\/assets\/brand\/home-a1-[^/]+\.webp$/.test(path)) return false
  return /^(README\.md|AGENTS\.md|\.github\/PULL_REQUEST_TEMPLATE\.md)$/.test(path) ||
    /^frontend\//.test(path) ||
    /^\.github\/ISSUE_TEMPLATE\//.test(path) ||
    /^docs\/.*\.(md|MD)$/.test(path) ||
    /^docs\/(api|erd|performance)\/\.gitkeep$/.test(path) ||
    /^docs\/ui\/prototypes\/premium-travel\/(review\.html|screenshots\/[^/]+\.png)$/.test(path) ||
    /^infra\/(docker|grafana|prometheus)\/\.gitkeep$/.test(path)
}

// Default to full checks unless we can prove this is the exact PR merge diff
// and every touched path is independent of the backend and integration runners.
export function shouldRunBackend({ event, base, head, git }) {
  if (event !== 'pull_request' || !sha.test(base) || !sha.test(head)) return true
  try {
    const parents = git(['rev-parse', 'HEAD^1', 'HEAD^2']).trim().split(/\s+/)
    if (parents.length !== 2 || parents[0] !== base || parents[1] !== head) return true
    const changed = git(['diff', '--name-only', '--no-renames', '-z', base, 'HEAD']).split('\0').filter(Boolean)
    return changed.length === 0 || changed.some(path => !isNonBackendPath(path))
  } catch {
    return true
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const run = shouldRunBackend({
    event: process.env.GITHUB_EVENT_NAME,
    base: process.env.PR_BASE_SHA,
    head: process.env.PR_HEAD_SHA,
    git: args => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }),
  })
  appendFileSync(process.env.GITHUB_OUTPUT, `run=${run}\n`)
  console.log(run ? 'Backend checks required.' : 'Verified documentation/frontend-only PR; backend checks not applicable.')
}
