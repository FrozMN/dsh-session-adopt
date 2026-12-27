/**
 * Tests for the import-dialog search.
 *
 * The search runs on the candidate cache of the last scan, so these tests drive
 * the real `ImportRegistry`/`SessionImportService` with a fake adapter that
 * reports a fixed candidate set: no Harness, no foreign store, no filesystem
 * walk. Covered here: match semantics (title, path, model, harness, terms),
 * path ranking, the page limit, request validation, and the status surface.
 *
 * Run with: `node --test dsh-session-adopt/test/import-search.test.mjs`
 */
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { SessionImportService } from '../import/index.js'
import { ImportError, ImportRegistry, MAX_SEARCH_QUERY_LENGTH } from '../import/registry.js'

/** Base timestamp used by the fixtures; higher index means newer. */
const BASE_MS = Date.UTC(2026, 4, 6, 7, 8, 9)

/**
 * Build one raw adapter candidate.
 * @param {number} index fixture index (also orders `updatedAt`).
 * @param {object} overrides fields to override.
 * @returns {object} adapter candidate row.
 */
function candidate(index, overrides = {}) {
  return {
    key: `fake:${index}`,
    foreignId: `foreign-${index}`,
    title: `Session ${index}`,
    cwd: 'D:/code/app',
    createdAt: BASE_MS + index,
    updatedAt: BASE_MS + index,
    messageCount: 2,
    sourceLabel: 'fake · D:/code',
    model: 'gpt-test',
    ...overrides,
  }
}

/**
 * Build a registry over a fixed candidate set.
 * @param {object[]} candidates adapter candidates.
 * @param {{ maxCandidates?: number }} [options] registry options.
 * @returns {ImportRegistry} registry sharing one fake adapter.
 */
function registryWith(candidates, options = {}) {
  const ctx = {
    workspaceRegistry: {
      list: () => [],
      get: () => undefined,
      create: async () => {
        throw new Error('search must never create a workspace')
      },
    },
    logger: { info() {}, warn() {} },
  }
  const adapter = {
    id: 'fake',
    title: { en: 'Fake harness', zh: '假工具' },
    available: async () => ({ available: true, roots: ['/fake-store'] }),
    listSessions: async () => candidates,
    readSession: async () => ({ messages: [] }),
  }
  return new ImportRegistry({ ctx, adapters: [adapter], options })
}

/**
 * Scan a fixture set and return the registry holding its cache.
 * @param {object[]} candidates fixture candidates.
 * @param {{ maxCandidates?: number }} [options] registry options.
 * @returns {Promise<ImportRegistry>} scanned registry.
 */
async function scanned(candidates, options = {}) {
  const registry = registryWith(candidates, options)
  await registry.scan({})
  return registry
}

test('search before any scan reports an empty universe', () => {
  const registry = registryWith([candidate(1)])
  const result = registry.search({ query: 'session' })
  assert.equal(result.candidateCount, 0)
  assert.equal(result.matchedCount, 0)
  assert.deepEqual(result.candidates, [])
  assert.equal(result.truncated, false)
})

test('workspace hints match an additional DSH 0.4 directory resource and report the main directory', async () => {
  const main = realpathSync(mkdtempSync(join(tmpdir(), 'session-adopt-hint-main-')))
  const extra = realpathSync(mkdtempSync(join(tmpdir(), 'session-adopt-hint-extra-')))
  const resources = [
    { kind: 'dir', path: main },
    { kind: 'dir', path: extra },
  ]
  const ctx = {
    workspaceRegistry: {
      list: () => [{
        id: 'ws-0',
        title: 'Current project',
        defaultEnvironmentId: 'env-0',
        sessionIds: [],
      }],
      get: () => undefined,
      environments: {
        get(environmentId) {
          assert.equal(environmentId, 'env-0')
          return { id: environmentId, resources }
        },
        mainDirectory(environmentId) {
          assert.equal(environmentId, 'env-0')
          return main
        },
      },
      create: async () => {
        throw new Error('a candidate with an existing Workspace must not create another')
      },
    },
    logger: { info() {}, warn() {} },
  }
  const adapter = {
    id: 'fake',
    title: { en: 'Fake harness', zh: '假工具' },
    available: async () => ({ available: true, roots: ['/fake-store'] }),
    listSessions: async () => [candidate(1, { cwd: extra })],
    readSession: async () => ({ messages: [] }),
  }
  const registry = new ImportRegistry({ ctx, adapters: [adapter], options: {} })
  const summary = await registry.scan({})
  assert.deepEqual(summary.candidates[0].workspaceHint, {
    kind: 'existing',
    workspaceId: 'ws-0',
    title: 'Current project',
    path: main,
  })
})

test('an empty query returns every candidate, newest first', async () => {
  const registry = await scanned([candidate(1), candidate(3), candidate(2)])
  const result = registry.search({})
  assert.equal(result.query, '')
  assert.equal(result.matchedCount, 3)
  assert.deepEqual(result.candidates.map((row) => row.foreignId), ['foreign-3', 'foreign-2', 'foreign-1'])
})

test('title terms match case-insensitively and every term must match', async () => {
  const registry = await scanned([
    candidate(1, { title: 'Fix flaky tests in CI' }),
    candidate(2, { title: 'Fix the build' }),
    candidate(3, { title: 'Documentation pass' }),
  ])
  assert.deepEqual(registry.search({ query: 'fix TESTS' }).candidates.map((row) => row.foreignId), ['foreign-1'])
  assert.deepEqual(registry.search({ query: 'fix' }).candidates.map((row) => row.foreignId), ['foreign-2', 'foreign-1'])
  assert.equal(registry.search({ query: 'nothing here' }).matchedCount, 0)
})

test('model, harness title and store label are searchable', async () => {
  const registry = await scanned([
    candidate(1, { model: 'deepseek-v4' }),
    candidate(2, { model: 'gpt-5' }),
  ])
  assert.deepEqual(registry.search({ query: 'deepseek' }).candidates.map((row) => row.foreignId), ['foreign-1'])
  assert.deepEqual(registry.search({ query: '假工具' }).candidates.map((row) => row.foreignId), ['foreign-2', 'foreign-1'])
  assert.equal(registry.search({ query: 'fake · d:/code' }).matchedCount, 2)
})

test('a path query matches the sessions held under that folder', async () => {
  const registry = await scanned([
    candidate(1, { cwd: 'D:\\code\\app' }),
    candidate(2, { cwd: 'D:\\code\\app\\packages\\web' }),
    candidate(3, { cwd: 'D:\\code\\app-old' }),
    candidate(4, { cwd: 'D:\\code\\other' }),
    candidate(5, { cwd: '' }),
  ])
  // Either separator, any case, and a trailing separator all match the same way.
  const expected = ['foreign-1', 'foreign-2', 'foreign-3']
  assert.deepEqual(registry.search({ query: 'd:\\code\\app' }).candidates.map((row) => row.foreignId), expected)
  assert.deepEqual(registry.search({ query: 'D:/CODE/APP/' }).candidates.map((row) => row.foreignId), expected)
  assert.deepEqual(registry.search({ query: '/packages/web' }).candidates.map((row) => row.foreignId), ['foreign-2'])
  assert.equal(registry.search({ query: 'D:/code/other' }).matchedCount, 1)
})

test('a folder path ranks exact and nested sessions above loose matches', async () => {
  const registry = await scanned([
    candidate(1, { cwd: 'D:/code/app' }),
    candidate(2, { cwd: 'D:/code/app/docs' }),
    candidate(3, { cwd: 'D:/code/app-old' }),
  ])
  const rows = registry.search({ query: 'D:/code/app' }).candidates
  assert.deepEqual(rows.map((row) => row.foreignId), ['foreign-1', 'foreign-2', 'foreign-3'])
})

test('a query spanning spaces is matched as one phrase, not split in two', async () => {
  const registry = await scanned([
    candidate(1, { cwd: 'C:/Program Files/My App' }),
    candidate(2, { cwd: 'C:/Program Files/Other' }),
  ])
  assert.deepEqual(registry.search({ query: 'c:\\program files\\my app' }).candidates.map((row) => row.foreignId), ['foreign-1'])
})

test('limit trims the page but keeps the full match count', async () => {
  const registry = await scanned([candidate(1), candidate(2), candidate(3), candidate(4)])
  const result = registry.search({ query: 'session', limit: 2 })
  assert.equal(result.candidates.length, 2)
  assert.equal(result.matchedCount, 4)
  assert.equal(result.truncated, true)
  const all = registry.search({ query: 'session', limit: 10 })
  assert.equal(all.candidates.length, 4)
  assert.equal(all.truncated, false)
})

test('the default page size comes from maxCandidates', async () => {
  const registry = await scanned([candidate(1), candidate(2), candidate(3)], { maxCandidates: 2 })
  const result = registry.search({ query: 'session' })
  assert.equal(result.candidates.length, 2)
  assert.equal(result.matchedCount, 3)
  assert.equal(result.truncated, true)
})

test('invalid queries and limits are rejected with a stable code', async () => {
  const registry = await scanned([candidate(1)])
  assert.throws(() => registry.search({ query: 42 }), (error) => {
    assert.ok(error instanceof ImportError)
    assert.equal(error.code, 'invalid-request')
    assert.match(error.message, /query must be a string/)
    return true
  })
  assert.throws(() => registry.search({ query: 'x'.repeat(MAX_SEARCH_QUERY_LENGTH + 1) }), /at most 200 characters/)
  assert.throws(() => registry.search({ query: 'a', limit: 0 }), /limit must be a positive number/)
  assert.throws(() => registry.search({ query: 'a', limit: 'lots' }), /limit must be a positive number/)
  // A query of exactly the limit is still accepted.
  assert.equal(registry.search({ query: 'x'.repeat(MAX_SEARCH_QUERY_LENGTH) }).matchedCount, 0)
})

test('the service exposes search and the searchable candidate count', async () => {
  const ctx = {
    workspaceRegistry: { list: () => [], get: () => undefined, create: async () => undefined },
    logger: { info() {}, warn() {} },
  }
  const adapter = {
    id: 'fake',
    title: { en: 'Fake harness', zh: '假工具' },
    available: async () => ({ available: true, roots: [] }),
    listSessions: async () => [candidate(1, { cwd: 'D:/code/app' }), candidate(2, { cwd: 'D:/code/other' })],
    readSession: async () => ({ messages: [] }),
  }
  const service = new SessionImportService({ ctx, adapters: [adapter], options: { importEnabled: true } })
  assert.equal(service.status().candidateCount, 0)
  await service.scan({})
  assert.equal(service.status().candidateCount, 2)
  assert.equal(service.search({ query: 'd:/code/app' }).matchedCount, 1)
  assert.equal(service.search({}).matchedCount, 2)
})
