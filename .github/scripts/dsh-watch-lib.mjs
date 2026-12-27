/**
 * Resolve a DeepSeek Harness release channel and prepare a conservative
 * compatibility update for a plugin repository.
 *
 * The npm `latest` dist-tag is the official stable channel. Do not infer
 * stability from semver prerelease spellings: DSH publishes its release
 * candidates through `latest` or `next` depending on the current rollout.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import semver from 'semver'

export const PACKAGE_NAME = '@deepseek-ai/dsh'
export const DIST_TAGS_URL = 'https://registry.npmjs.org/-/package/@deepseek-ai/dsh/dist-tags'
export const CHANNEL_TAGS = Object.freeze({
  stable: 'latest',
  next: 'next',
  alpha: 'alpha',
})

export class WatchError extends Error {
  constructor(message) {
    super(message)
    this.name = 'WatchError'
  }
}

/**
 * Accept only one exact semantic version, never a range or a tag.
 * @param {unknown} raw version text.
 * @returns {string} canonical semver.
 */
export function normalizeVersion(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new WatchError('a DSH version (or release channel) is required')
  }
  const version = semver.valid(raw.trim())
  if (version === null) {
    throw new WatchError(`not an exact semantic version: ${JSON.stringify(raw)}`)
  }
  return version
}

/**
 * Resolve the target from npm's dist-tags, or use an explicit exact version.
 * @param {{channel?: string, version?: string, fetchImpl?: typeof fetch}} options target selection.
 * @returns {Promise<{version: string, channel: string, distTag: string | null}>} resolved target.
 */
export async function resolveTarget(options = {}) {
  const { channel = 'stable', version = '', fetchImpl = globalThis.fetch } = options
  if (typeof version === 'string' && version.trim() !== '') {
    return { version: normalizeVersion(version), channel: 'explicit', distTag: null }
  }
  const distTag = CHANNEL_TAGS[channel]
  if (distTag === undefined) {
    throw new WatchError(`unknown DSH channel ${JSON.stringify(channel)}; use stable, next or alpha`)
  }
  if (typeof fetchImpl !== 'function') throw new WatchError('fetch is unavailable')
  let response
  try {
    response = await fetchImpl(DIST_TAGS_URL, {
      headers: { accept: 'application/json', 'user-agent': 'dsh-plugin-compatibility-watch' },
    })
  } catch (error) {
    throw new WatchError(`could not read DSH npm dist-tags: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!response.ok) {
    throw new WatchError(`could not read DSH npm dist-tags: HTTP ${response.status}`)
  }
  const tags = await response.json()
  return { version: normalizeVersion(tags?.[distTag]), channel, distTag }
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`)
}

function renderChangelog(existing, { newVersion, target, oldRange, newRange, date }) {
  const rangeSentence = oldRange === newRange
    ? `The existing \`engines.dsh\` range (${oldRange}) already admitted this release.`
    : `Widened \`engines.dsh\` from ${oldRange} to ${newRange} after the runtime checks passed.`
  const entry = [
    `## ${newVersion} — ${date}`,
    '',
    `Automated DSH compatibility sync for DSH \`${target}\`.`,
    '',
    '### Changed',
    '',
    `- ${rangeSentence}`,
    `- Recorded DSH \`${target}\` in \`.github/dsh-compat.json\` and bumped the plugin patch version for this compatibility release.`,
    '',
  ].join('\n')
  if (existing === undefined) return `# Changelog\n\n${entry}`
  const heading = existing.search(/^## /m)
  if (heading === -1) return `${existing.trimEnd()}\n\n${entry}`
  return `${existing.slice(0, heading).trimEnd()}\n\n${entry}\n${existing.slice(heading)}`
}

/**
 * Decide whether a DSH version is already tracked, and stage a compatibility
 * release in memory. Nothing is written until `applyPreparedUpdate` is called.
 * @param {string} repoRoot plugin repository root.
 * @param {string} target exact DSH version.
 * @param {{now?: Date}} [options] current date for the changelog.
 */
export function planUpdate(repoRoot, target, { now = new Date() } = {}) {
  target = normalizeVersion(target)
  const manifestPath = join(repoRoot, 'package.json')
  const compatPath = join(repoRoot, '.github', 'dsh-compat.json')
  const changelogPath = join(repoRoot, 'CHANGELOG.md')
  const lockPath = join(repoRoot, 'package-lock.json')
  const manifest = readJson(manifestPath)
  const oldRange = manifest?.engines?.dsh
  if (typeof oldRange !== 'string' || oldRange.trim() === '') {
    throw new WatchError(`${manifest.name ?? 'package'}: engines.dsh must be a non-empty string`)
  }
  if (semver.valid(manifest.version) === null) {
    throw new WatchError(`${manifest.name ?? 'package'}: package version must be valid semver`)
  }
  const meta = existsSync(compatPath) ? readJson(compatPath) : { schemaVersion: 1, tested: [] }
  if (!Array.isArray(meta.tested) || meta.tested.some((version) => semver.valid(version) === null)) {
    throw new WatchError('.github/dsh-compat.json: tested must be an array of exact DSH versions')
  }
  const tested = [...new Set(meta.tested.map(normalizeVersion))]
  const satisfies = (version, range) => semver.satisfies(version, range)
  const accepted = satisfies(target, oldRange)
  const alreadyTested = tested.includes(target)
  const highest = [...tested].sort(semver.compare).at(-1)

  if (alreadyTested && accepted) {
    return { needsUpdate: false, action: 'none', reason: 'already-tested', target, tested, oldRange, newRange: oldRange }
  }
  if (alreadyTested && !accepted) {
    throw new WatchError(
      `DSH ${target} is recorded as tested, but engines.dsh (${oldRange}) now excludes it. Fix the manifest or remove the stale record manually.`,
    )
  }
  if (highest !== undefined && semver.lt(target, highest)) {
    return {
      needsUpdate: false,
      action: 'none',
      reason: `older-than-tested (${highest})`,
      target,
      tested,
      oldRange,
      newRange: oldRange,
    }
  }

  const newRange = accepted ? oldRange : `${oldRange} || ^${target}`
  if (!satisfies(target, newRange)) {
    throw new WatchError(`internal error: ${newRange} still rejects DSH ${target}`)
  }
  const newPluginVersion = semver.inc(manifest.version, 'patch')
  if (newPluginVersion === null) throw new WatchError(`cannot bump plugin version ${manifest.version}`)
  const updatedManifest = {
    ...manifest,
    version: newPluginVersion,
    engines: { ...manifest.engines, dsh: newRange },
  }
  const updatedMeta = {
    ...meta,
    schemaVersion: meta.schemaVersion ?? 1,
    tested: [...tested, target].sort(semver.compare),
  }
  let updatedLock
  if (existsSync(lockPath)) {
    const lock = readJson(lockPath)
    if (lock.name === manifest.name) {
      lock.version = newPluginVersion
      if (lock.packages?.[''] !== undefined) lock.packages[''].version = newPluginVersion
      updatedLock = lock
    }
  }
  const existingChangelog = existsSync(changelogPath) ? readFileSync(changelogPath, 'utf8').replace(/\r\n/g, '\n') : undefined
  const changelog = renderChangelog(existingChangelog, {
    newVersion: newPluginVersion,
    target,
    oldRange,
    newRange,
    date: now.toISOString().slice(0, 10),
  })
  return {
    needsUpdate: true,
    action: 'update',
    target,
    oldPluginVersion: manifest.version,
    newPluginVersion,
    oldRange,
    newRange,
    tested: updatedMeta.tested,
    files: { manifestPath, compatPath, changelogPath, lockPath, manifest: updatedManifest, meta: updatedMeta, lock: updatedLock, changelog },
  }
}

/**
 * Persist a prepared update. Call only after the caller accepts the plan.
 * @param {ReturnType<typeof planUpdate>} plan update returned by planUpdate.
 * @returns {ReturnType<typeof planUpdate>} the same plan without staged file bodies.
 */
export function applyPreparedUpdate(plan) {
  if (!plan.needsUpdate) return plan
  const { files, ...summary } = plan
  writeJson(files.manifestPath, files.manifest)
  writeJson(files.compatPath, files.meta)
  writeFileSync(files.changelogPath, files.changelog)
  if (files.lock !== undefined) writeJson(files.lockPath, files.lock)
  return summary
}
