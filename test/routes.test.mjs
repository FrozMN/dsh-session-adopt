/**
 * Host composition smoke test for the route registrations.
 *
 * The real WebServer owns HTTP admission. This test pins the registration
 * contract this plugin must satisfy on DSH 0.3: every route asks the WebServer
 * for required authentication, and the Host half no longer depends on the
 * removed `connection` or `sessions` services.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { apply, inject } from '../index.js'

test('host routes declare WebServer auth and no longer inject removed services', async () => {
  const registrations = []
  const cleanups = []

  const ctx = {
    effect(effect) {
      const cleanup = effect()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
    },
    webServer: {
      register(route) {
        registrations.push(route)
        return () => {}
      },
    },
    sessionPersistence: {
      async list() {
        return []
      },
      async stat() {
        return undefined
      },
    },
    workspaceRegistry: {
      list() {
        return []
      },
      get() {
        return undefined
      },
      async create() {
        return { id: 'unused', path: 'unused', title: 'unused', sessionIds: [] }
      },
    },
    sessionData: {
      async create() {
        return { async flush() {}, async close() {} }
      },
    },
    logger: {
      info() {},
      warn() {},
      error() {},
    },
  }

  assert.deepEqual(
    [...inject].sort(),
    ['sessionData', 'sessionPersistence', 'webServer', 'workspaceRegistry'],
  )
  assert.ok(!inject.includes('connection'))
  assert.ok(!inject.includes('sessions'))

  apply(ctx, { startupScan: false, pollIntervalMs: 60_000 })
  try {
    assert.equal(registrations.length, 7)
    for (const route of registrations) {
      assert.equal(route.auth, 'required', `${route.path} must require route auth`)
    }
    assert.deepEqual(
      registrations.map((route) => route.path).sort(),
      [
        '/session-adopt/scan',
        '/session-adopt/status',
        '/session-import/import',
        '/session-import/scan',
        '/session-import/search',
        '/session-import/sources',
        '/session-import/status',
      ].sort(),
    )
  } finally {
    for (const cleanup of cleanups) await cleanup()
  }
})
