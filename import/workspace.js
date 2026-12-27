/**
 * Compatibility helpers for the Workspace registry across DSH 0.3 and 0.4.
 *
 * DSH 0.4 moves a Workspace's directories into an owned environment and
 * removes the `Workspace.path` field. That environment may carry more than
 * one directory resource; its first directory is still the Workspace's main
 * directory. DSH 0.3 exposed only the main directory as `workspace.path` and
 * has no `environments` reader. Keep both shapes behind the read-only helpers
 * below so callers never guess from a directory a newer record no longer stores.
 */

/**
 * Read the directory resources of a Workspace's DSH 0.4 default environment.
 * @param {object} registry the Host's Workspace registry.
 * @param {string} environmentId default environment id.
 * @returns {readonly object[] | undefined} the environment resources, when readable.
 */
function environmentResources(registry, environmentId) {
  const environments = registry?.environments
  if (typeof environmentId !== 'string' || environmentId === ''
    || environments === null || typeof environments !== 'object'
    || typeof environments.get !== 'function') return undefined
  const resources = environments.get(environmentId)?.resources
  return Array.isArray(resources) ? resources : undefined
}

/**
 * Read the main directory of one Workspace.
 *
 * On DSH 0.3 this is the record's `path`. On DSH 0.4 it is the first
 * directory of the Workspace's default environment, read through the
 * registry's `environments.mainDirectory()` API. A missing environment on a
 * 0.4 record throws from that API; that is a corrupt registry, not a reason
 * to silently fall back to a stale or undefined path.
 *
 * @param {object} registry the Host's Workspace registry (`ctx.workspaceRegistry`).
 * @param {object} workspace a Workspace entity or registry snapshot.
 * @returns {string | undefined} the Workspace's main directory.
 */
export function workspaceDirectory(registry, workspace) {
  if (workspace === null || typeof workspace !== 'object') return undefined
  const environmentId = workspace.defaultEnvironmentId
  const environments = registry?.environments
  if (typeof environmentId === 'string' && environmentId !== ''
    && environments !== null && typeof environments === 'object') {
    if (typeof environments.mainDirectory === 'function') {
      const directory = environments.mainDirectory(environmentId)
      if (typeof directory === 'string' && directory !== '') return directory
    }
    const main = environmentResources(registry, environmentId)
      ?.find((resource) => resource?.kind === 'dir' && typeof resource.path === 'string' && resource.path !== '')?.path
    if (typeof main === 'string' && main !== '') return main
  }
  return typeof workspace.path === 'string' && workspace.path !== ''
    ? workspace.path
    : undefined
}

/**
 * Read every directory resource of one Workspace, in environment order.
 *
 * DSH 0.4's `EnvironmentStore.get(id).resources` is the authoritative list
 * for indexing and matching. Only `kind: 'dir'` entries are directories. A
 * registry that exposes only `mainDirectory` (or a DSH 0.3 Workspace with only
 * `path`) still yields its single main directory as a fallback.
 *
 * @param {object} registry the Host's Workspace registry (`ctx.workspaceRegistry`).
 * @param {object} workspace a Workspace entity or registry snapshot.
 * @returns {string[]} canonical directory resources, duplicates removed.
 */
export function workspaceDirectories(registry, workspace) {
  if (workspace === null || typeof workspace !== 'object') return []
  const environmentId = workspace.defaultEnvironmentId
  const resources = environmentResources(registry, environmentId)
  if (resources !== undefined) {
    const directories = []
    for (const resource of resources) {
      if (resource?.kind === 'dir' && typeof resource.path === 'string' && resource.path !== ''
        && !directories.includes(resource.path)) directories.push(resource.path)
    }
    if (directories.length > 0) return directories
  }
  const main = workspaceDirectory(registry, workspace)
  return main === undefined ? [] : [main]
}
