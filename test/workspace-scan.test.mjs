/**
 * DSH 0.4 Workspace contract for the Host scan.
 *
 * In 0.4 a Workspace no longer has `path`: its directory lives in its default
 * environment, several Workspaces may share that directory, and activity for
 * one Workspace must not be attributed to a sibling by path. This drives the
 * real `apply()` routes against the new service shape without touching a live
 * profile.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'

import { apply } from '../index.js'
import { workspaceDirectories, workspaceDirectory } from '../import/workspace.js'

const DAY = 24 * 60 * 60 * 1000

/** Build a small response recorder for a Host WebServer route. */
function postJson(route, body) {
  return new Promise((resolve, reject) => {
    const req = Readable.from([Buffer.from(JSON.stringify(body))])
    req.method = 'POST'
    req.headers = { 'content-type': 'application/json' }
    const chunks = []
    const res = {
      statusCode: 200,
      setHeader() {},
      end(chunk) {
        if (chunk !== undefined) chunks.push(Buffer.from(chunk))
        resolve({
          status: res.statusCode,
          body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
        })
      },
    }
    Promise.resolve(route.handler(req, res)).catch(reject)
  })
}

test('workspace helpers read all DSH 0.4 directory resources and keep the main path separate', () => {
  const environments = {
    get(id) {
      assert.equal(id, 'env-new')
      return {
        id,
        resources: [
          { kind: 'dir', path: '/main/from/environment' },
          { kind: 'dir', path: '/extra/from/environment' },
        ],
      }
    },
    mainDirectory(id) {
      assert.equal(id, 'env-new')
      return '/main/from/environment'
    },
  }
  const workspace = { defaultEnvironmentId: 'env-new', path: '/stale/legacy' }
  assert.equal(workspaceDirectory({ environments }, workspace), '/main/from/environment')
  assert.deepEqual(workspaceDirectories({ environments }, workspace), [
    '/main/from/environment',
    '/extra/from/environment',
  ])
  const mainOnly = { environments: { mainDirectory: () => '/main/only' } }
  assert.deepEqual(workspaceDirectories(mainOnly, { defaultEnvironmentId: 'env-main-only' }), ['/main/only'])
  assert.equal(workspaceDirectory({}, { path: '/main/legacy' }), '/main/legacy')
  assert.deepEqual(workspaceDirectories({}, { path: '/main/legacy' }), ['/main/legacy'])
  assert.equal(workspaceDirectory({}, { title: 'missing directory' }), undefined)
  assert.deepEqual(workspaceDirectories({}, { title: 'missing directory' }), [])
})

test('manual scan uses DSH 0.4 environments and attributes activity by Workspace id', async () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'session-adopt-0441-')))
  const now = Date.now()
  const routes = new Map()
  const cleanups = []
  const calls = []
  const first = {
    id: 'ws-first',
    defaultEnvironmentId: 'env-first',
    title: 'First project',
    updatedAt: new Date(now - DAY).toISOString(),
    sessionIds: [],
    async attachSession(sessionId) {
      calls.push(['attach', String(this.id), sessionId])
      this.sessionIds.unshift(sessionId)
    },
  }
  const second = {
    id: 'ws-second',
    defaultEnvironmentId: 'env-second',
    title: 'Second project with the same main directory',
    updatedAt: new Date(now - DAY).toISOString(),
    sessionIds: [],
    async attachSession(sessionId) {
      calls.push(['attach', String(this.id), sessionId])
      this.sessionIds.unshift(sessionId)
    },
  }
  const mainDirectories = new Map([['env-first', [cwd]], ['env-second', [cwd]]])
  const workspaceRegistry = {
    list: () => [first, second],
    get: (id) => [first, second].find((workspace) => workspace.id === id),
    environments: {
      mainDirectory(id) {
        const directories = mainDirectories.get(id)
        if (directories === undefined) throw new Error(`unknown environment ${id}`)
        return directories[0]
      },
      get(id) {
        const directories = mainDirectories.get(id)
        return directories === undefined
          ? undefined
          : { id, resources: directories.map((path) => ({ kind: 'dir', path })) }
      },
    },
    async create() {
      calls.push(['create'])
      throw new Error('the existing Workspace must be reused')
    },
  }
  const ctx = {
    effect(effect) {
      const cleanup = effect()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
    },
    logger: { info() {}, warn() {}, error() {} },
    webServer: {
      register(route) {
        routes.set(route.path, route)
        return () => {}
      },
    },
    sessionPersistence: {
      async list() {
        return [{
          header: { version: 4, id: 'outside-session', createdAt: now, cwd },
          formatStatus: 'current',
        }]
      },
    },
    sessionData: { async create() { throw new Error('not used by scan') } },
    workspaceRegistry,
  }

  apply(ctx, { startupScan: false, pollIntervalMs: 60_000, activeWindowMs: 60_000 })
  try {
    assert.ok(!('path' in first))
    const result = await postJson(routes.get('/session-adopt/scan'), { scope: 'all' })
    assert.equal(result.status, 200)
    assert.equal(result.body.ok, true)
    const scan = result.body.scan
    assert.equal(scan.trigger, 'manual')
    assert.equal(scan.attachedCount, 1)
    assert.equal(scan.attached[0].workspaceId, 'ws-first')
    assert.equal(scan.attached[0].workspaceTitle, 'First project')
    assert.equal(scan.attached[0].path, cwd)
    assert.deepEqual(first.sessionIds, ['outside-session'])
    assert.deepEqual(second.sessionIds, [])
    assert.equal(scan.createdCount, 0)
    assert.equal(scan.errorCount, 0)
    assert.equal(scan.activeWorkspaceCount, 1)
    assert.deepEqual(scan.activeWorkspaces.map((workspace) => workspace.workspaceId), ['ws-first'])
    assert.equal(scan.activeWorkspaces[0].path, cwd)
    assert.deepEqual(calls, [['attach', 'ws-first', 'outside-session']])
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup()
  }
})

test('manual scan matches additional environment directories, attributes activity, and reports the main path', async () => {
  const main = realpathSync(mkdtempSync(join(tmpdir(), 'session-adopt-multi-main-')))
  const extra = realpathSync(mkdtempSync(join(tmpdir(), 'session-adopt-multi-extra-')))
  const now = Date.now()
  const routes = new Map()
  const cleanups = []
  const calls = []
  const first = {
    id: 'ws-primary',
    defaultEnvironmentId: 'env-primary',
    title: 'Primary multi-directory project',
    updatedAt: new Date(now - DAY).toISOString(),
    sessionIds: [],
    async attachSession(sessionId) {
      calls.push(['attach', String(this.id), sessionId])
      this.sessionIds.unshift(sessionId)
    },
  }
  const second = {
    id: 'ws-shadow',
    defaultEnvironmentId: 'env-shadow',
    title: 'Second Workspace sharing the extra directory',
    updatedAt: new Date(now - DAY).toISOString(),
    sessionIds: [],
    async attachSession(sessionId) {
      calls.push(['attach', String(this.id), sessionId])
      this.sessionIds.unshift(sessionId)
    },
  }
  const resources = new Map([
    ['env-primary', [{ kind: 'dir', path: main }, { kind: 'dir', path: extra }]],
    ['env-shadow', [{ kind: 'dir', path: extra }]],
  ])
  const workspaceRegistry = {
    list: () => [first, second],
    get: (id) => [first, second].find((workspace) => workspace.id === id),
    environments: {
      get(id) {
        const entries = resources.get(id)
        return entries === undefined ? undefined : { id, resources: entries }
      },
      mainDirectory(id) {
        const entries = resources.get(id)
        if (entries === undefined) throw new Error(`unknown environment ${id}`)
        return entries[0].path
      },
    },
    async create() {
      calls.push(['create'])
      throw new Error('an extra directory must match the existing Workspace, not create another')
    },
  }
  const ctx = {
    effect(effect) {
      const cleanup = effect()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
    },
    logger: { info() {}, warn() {}, error() {} },
    webServer: {
      register(route) {
        routes.set(route.path, route)
        return () => {}
      },
    },
    sessionPersistence: {
      async list() {
        return [{
          header: { version: 4, id: 'secondary-session', createdAt: Date.now(), cwd: extra },
          formatStatus: 'current',
        }]
      },
    },
    sessionData: { async create() { throw new Error('not used by scan') } },
    workspaceRegistry,
  }

  apply(ctx, {
    startupScan: false,
    pollIntervalMs: 60_000,
    activeWindowMs: 60_000,
    autoCreateWorkspaces: true,
  })
  try {
    assert.deepEqual(workspaceDirectories(workspaceRegistry, first), [main, extra])
    const result = await postJson(routes.get('/session-adopt/scan'), { scope: 'active' })
    assert.equal(result.status, 200)
    assert.equal(result.body.ok, true)
    const scan = result.body.scan
    assert.equal(scan.trigger, 'manual')
    assert.equal(scan.attachedCount, 1)
    assert.equal(scan.attached[0].sessionId, 'secondary-session')
    assert.equal(scan.attached[0].workspaceId, 'ws-primary')
    assert.equal(scan.attached[0].path, main)
    assert.equal(scan.createdCount, 0)
    assert.equal(scan.deferredCount, 0)
    assert.equal(scan.errorCount, 0)
    assert.deepEqual(first.sessionIds, ['secondary-session'])
    assert.deepEqual(second.sessionIds, [])
    assert.equal(scan.activeWorkspaceCount, 1)
    assert.deepEqual(scan.activeWorkspaces.map((workspace) => workspace.workspaceId), ['ws-primary'])
    assert.equal(scan.activeWorkspaces[0].path, main)
    assert.deepEqual(calls, [['attach', 'ws-primary', 'secondary-session']])
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup()
  }
})

test('manual scan creates a DSH 0.4 Workspace and reports its environment directory', async () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'session-adopt-0441-new-')))
  const now = Date.now()
  const routes = new Map()
  const cleanups = []
  const workspaces = []
  const mainDirectories = new Map()
  const workspaceRegistry = {
    list: () => workspaces,
    get: (id) => workspaces.find((workspace) => String(workspace.id) === id),
    environments: {
      mainDirectory(id) {
        const directories = mainDirectories.get(id)
        if (directories === undefined) throw new Error(`unknown environment ${id}`)
        return directories[0]
      },
      get(id) {
        const directories = mainDirectories.get(id)
        return directories === undefined
          ? undefined
          : { id, resources: directories.map((path) => ({ kind: 'dir', path })) }
      },
    },
    async create(path) {
      const existing = workspaces.find((workspace) => mainDirectories.get(workspace.defaultEnvironmentId)[0] === path)
      if (existing !== undefined) return existing
      const environmentId = `env-${workspaces.length + 1}`
      const workspace = {
        id: `ws-${workspaces.length + 1}`,
        defaultEnvironmentId: environmentId,
        title: 'New project',
        updatedAt: new Date(now).toISOString(),
        sessionIds: [],
        async attachSession(sessionId) {
          if (!workspaces.some((candidate) => candidate.sessionIds.includes(sessionId))) this.sessionIds.unshift(sessionId)
        },
      }
      mainDirectories.set(environmentId, [path])
      workspaces.push(workspace)
      return workspace
    },
  }
  const ctx = {
    effect(effect) {
      const cleanup = effect()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
    },
    logger: { info() {}, warn() {}, error() {} },
    webServer: {
      register(route) {
        routes.set(route.path, route)
        return () => {}
      },
    },
    sessionPersistence: {
      async list() {
        return [{
          header: { version: 4, id: 'fresh-session', createdAt: now, cwd },
          formatStatus: 'current',
        }]
      },
    },
    sessionData: { async create() { throw new Error('not used by scan') } },
    workspaceRegistry,
  }
  apply(ctx, {
    startupScan: false,
    pollIntervalMs: 60_000,
    activeWindowMs: 60_000,
    autoCreateWorkspaces: true,
  })
  try {
    const result = await postJson(routes.get('/session-adopt/scan'), { scope: 'all' })
    assert.equal(result.status, 200)
    const scan = result.body.scan
    assert.equal(scan.createdCount, 1)
    assert.equal(scan.created[0].workspaceId, 'ws-1')
    assert.equal(scan.created[0].path, cwd)
    assert.equal(scan.attachedCount, 1)
    assert.equal(scan.attached[0].workspaceId, 'ws-1')
    assert.equal(scan.attached[0].path, cwd)
    assert.equal(workspaces.length, 1)
    assert.equal('path' in workspaces[0], false)
    assert.equal(workspaceDirectory(workspaceRegistry, workspaces[0]), cwd)
    assert.deepEqual(workspaces[0].sessionIds, ['fresh-session'])
    assert.equal(scan.errorCount, 0)
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup()
  }
})
