/**
 * Optional contract check against an installed DSH runtime.
 *
 * The other tests are self-contained. This one catches drift in the native
 * session artifact by loading the real Session validators when a DSH
 * installation is supplied through DSH_INSTALL_DIR. Run it for every supported
 * line (verified with 0.3.0-rc.5 and 0.4.0-rc.1). It runs in CI after
 * installing the target DSH version, and locally with Electron acting as Node
 * for the Desktop ASAR. A normal `npm test` without DSH skips it.
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { buildSessionArtifact } from '../import/events.js'

const installDir = process.env.DSH_INSTALL_DIR
const requireFromDsh = installDir === undefined
  ? undefined
  : createRequire(join(installDir, 'package.json'))

/** Load one installed DSH package through the runtime's own dependency graph. */
async function runtimeModule(specifier) {
  if (requireFromDsh === undefined) throw new Error('DSH_INSTALL_DIR is not set')
  return await import(pathToFileURL(requireFromDsh.resolve(specifier)).href)
}

let runtime
let skip
if (requireFromDsh === undefined) {
  skip = 'DSH_INSTALL_DIR is not set; install DSH and rerun to check the live contract'
} else {
  try {
    runtime = {
      session: await runtimeModule('@deepseek-ai/dsh-session'),
      store: await runtimeModule('@deepseek-ai/dsh-session-store'),
    }
  } catch (error) {
    if (process.env.DSH_CONTRACT_REQUIRED === '1') throw error
    skip = `installed DSH packages are not loadable by this Node (${error.code ?? error.message}); run with the DSH runtime`
  }
}

test('imported session artifact passes the installed DSH Session validators', { skip }, async () => {
  const now = Date.now()
  const artifact = buildSessionArtifact({
    foreignId: 'runtime-contract-probe',
    title: 'Runtime contract probe',
    cwd: process.cwd(),
    createdAt: now - 5_000,
    updatedAt: now,
    provider: 'pi-ai',
    model: 'contract-probe',
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'hello' }], timestamp: now - 5_000 },
      { role: 'assistant', content: [{ type: 'text', text: 'hi' }], timestamp: now - 4_000 },
      { role: 'user', content: [{ type: 'text', text: 'do work' }], timestamp: now - 3_000 },
      {
        role: 'assistant',
        content: [
          { type: 'reasoning', text: 'think' },
          { type: 'tool-call', id: 'call-1', name: 'bash', arguments: '{"command":"echo hi"}' },
        ],
        timestamp: now - 2_000,
        usage: { inputTokens: 3, outputTokens: 2 },
      },
      { role: 'tool', toolCallId: 'call-1', content: [{ type: 'text', text: 'hi' }], isError: false, timestamp: now - 1_000 },
    ],
  }, { id: 'session-adopt-runtime-probe', now })

  assert.equal(runtime.session.SESSION_FORMAT_VERSION, 4)
  assert.equal(artifact.header.version, runtime.session.SESSION_FORMAT_VERSION)
  const checked = runtime.session.checkSessionLog(
    artifact.header.id,
    artifact.header,
    artifact.events,
    0,
    'snapshot',
  )
  assert.equal(checked.events.length, artifact.events.length)
  // The persisted provider writes the same accepted seed. Replaying it here
  // also checks message roles, tool-call/result references and surface state
  // against the installed runtime, not just the local mock.
  assert.doesNotThrow(() => runtime.store.validateSessionLog(
    artifact.header,
    artifact.events,
    0,
    'snapshot',
  ))
})
