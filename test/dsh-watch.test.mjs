import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { applyPreparedUpdate, planUpdate, resolveTarget } from '../.github/scripts/dsh-watch-lib.mjs'

function fixture(t, { version = '0.1.2', range = '^0.4.0-rc.1', tested = ['0.4.0-rc.1'] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-watch-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, '.github'), { recursive: true })
  writeFileSync(join(root, 'package.json'), JSON.stringify({
    name: 'fixture-plugin',
    version,
    engines: { dsh: range },
  }, null, 2) + '\n')
  writeFileSync(join(root, '.github', 'dsh-compat.json'), JSON.stringify({
    schemaVersion: 1,
    tested,
  }, null, 2) + '\n')
  writeFileSync(join(root, 'package-lock.json'), JSON.stringify({
    name: 'fixture-plugin',
    version,
    lockfileVersion: 3,
    packages: { '': { name: 'fixture-plugin', version } },
  }, null, 2) + '\n')
  writeFileSync(join(root, 'CHANGELOG.md'), '# Changelog\n\n## old — 2026-01-01\n\n- Existing entry.\n')
  return root
}

test('stable and next channels resolve through npm dist-tags', async () => {
  const fetchImpl = async () => new Response(JSON.stringify({
    latest: '0.3.0-rc.5',
    next: '0.4.0-rc.1',
    alpha: '0.4.0-alpha.3',
  }), { status: 200 })
  assert.deepEqual(await resolveTarget({ fetchImpl }), {
    version: '0.3.0-rc.5', channel: 'stable', distTag: 'latest',
  })
  assert.equal((await resolveTarget({ channel: 'next', fetchImpl })).version, '0.4.0-rc.1')
  assert.deepEqual(await resolveTarget({ version: '0.5.0-rc.1', fetchImpl }), {
    version: '0.5.0-rc.1', channel: 'explicit', distTag: null,
  })
  await assert.rejects(resolveTarget({ version: '^0.4.0', fetchImpl }), /not an exact semantic version/)
})

test('an already tested release admitted by engines.dsh is a no-op', (t) => {
  const root = fixture(t)
  const before = readFileSync(join(root, 'package.json'), 'utf8')
  const plan = planUpdate(root, '0.4.0-rc.1')
  assert.equal(plan.needsUpdate, false)
  assert.equal(plan.reason, 'already-tested')
  applyPreparedUpdate(plan)
  assert.equal(readFileSync(join(root, 'package.json'), 'utf8'), before)
})

test('a new final release already covered by a prerelease range bumps the plugin patch', (t) => {
  const root = fixture(t, { range: '^0.3.0-rc.2 || ^0.4.0-rc.1', tested: ['0.3.0-rc.5', '0.4.0-rc.1'] })
  const plan = planUpdate(root, '0.4.0', { now: new Date('2026-12-30T12:00:00Z') })
  assert.equal(plan.needsUpdate, true)
  assert.equal(plan.newPluginVersion, '0.1.3')
  assert.equal(plan.newRange, plan.oldRange)
  applyPreparedUpdate(plan)
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
  const meta = JSON.parse(readFileSync(join(root, '.github', 'dsh-compat.json'), 'utf8'))
  assert.equal(manifest.version, '0.1.3')
  assert.equal(manifest.engines.dsh, '^0.3.0-rc.2 || ^0.4.0-rc.1')
  assert.equal(lock.version, '0.1.3')
  assert.equal(lock.packages[''].version, '0.1.3')
  assert.deepEqual(meta.tested, ['0.3.0-rc.5', '0.4.0-rc.1', '0.4.0'])
  const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8')
  assert.match(changelog, /\n## 0\.1\.3 — 2026-12-30\n/)
  assert.match(changelog, /already admitted this release/)
  assert.ok(changelog.indexOf('0.1.3') < changelog.indexOf('## old'))
  assert.equal(planUpdate(root, '0.4.0').reason, 'already-tested')
})

test('a new minor line widens engines.dsh only in the staged candidate', (t) => {
  const root = fixture(t)
  const before = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const plan = planUpdate(root, '0.5.0-rc.1', { now: new Date('2027-01-05T00:00:00Z') })
  assert.equal(plan.oldRange, before.engines.dsh)
  assert.equal(plan.newRange, '^0.4.0-rc.1 || ^0.5.0-rc.1')
  assert.equal(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version, before.version)
  applyPreparedUpdate(plan)
  assert.equal(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).engines.dsh, plan.newRange)
  assert.match(readFileSync(join(root, 'CHANGELOG.md'), 'utf8'), /Widened `engines\.dsh`/)
})

test('a stable dist-tag older than a tested preview never downgrades the record', (t) => {
  const root = fixture(t, { version: '0.4.2', tested: ['0.4.0-rc.1'] })
  const plan = planUpdate(root, '0.3.0-rc.5')
  assert.equal(plan.needsUpdate, false)
  assert.match(plan.reason, /older-than-tested/)
  assert.deepEqual(plan.tested, ['0.4.0-rc.1'])
})

test('a tested version later excluded by the manifest requires a human decision', (t) => {
  const root = fixture(t, { tested: ['0.3.0-rc.5'], range: '^0.4.0-rc.1' })
  assert.throws(() => planUpdate(root, '0.3.0-rc.5'), /recorded as tested, but engines\.dsh/)
})
