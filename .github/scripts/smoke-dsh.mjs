#!/usr/bin/env node
/**
 * Boot the real DSH Web app in an isolated DSH_HOME, install this checkout as
 * a linked profile bundle, and verify that dsh-session-adopt serves its status route.
 *
 * In CI: set DSH_SMOKE_CLI to <runtime>/node_modules/@deepseek-ai/dsh/lib/bin.js.
 * Locally on Windows Desktop: no variable is needed; the running Electron
 * executable is reused as Node so it can read the packaged ASAR.
 */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'))
const HEALTH_PATH = '/session-adopt/status'
const HEALTHY_TEXT = 'session-adopt'

const ciCli = process.env.DSH_SMOKE_CLI
const cliEntry = ciCli ?? join(process.env.DSH_INSTALL_DIR ?? '', 'lib', 'bin.js')
const executable = ciCli ? process.execPath : (process.env.DSH_NODE_EXECUTABLE ?? process.execPath)
if (ciCli !== undefined && !existsSync(cliEntry)) throw new Error(`DSH CLI entry not found: ${cliEntry}`)
if (ciCli === undefined && process.env.DSH_NODE_EXECUTABLE === undefined) {
  throw new Error('set DSH_SMOKE_CLI for a Node-installed DSH runtime, or run inside Desktop DSH')
}
if (!existsSync(executable)) throw new Error(`Node/Electron executable not found: ${executable}`)

// pnpm 10 on Windows mis-resolves an absolute `link:` when the profile and
// the checkout live on different drives, so keep the local temp home beside
// the repository there. Linux CI still uses the normal OS temp directory.
const tempBase = process.env.DSH_SMOKE_TMP || (process.platform === 'win32' ? dirname(repoRoot) : tmpdir())
const home = mkdtempSync(join(tempBase, '.dsh-session-adopt-smoke-'))
const cleanEnv = {
  ...process.env,
  DSH_HOME: home,
  DSH_TELEMETRY_DISABLED: '1',
  NO_COLOR: '1',
  FORCE_COLOR: '0',
}
if (ciCli === undefined && executable === process.env.DSH_NODE_EXECUTABLE) cleanEnv.ELECTRON_RUN_AS_NODE = '1'

function redact(text) {
  return String(text).replace(/token=[A-Za-z0-9_-]+/g, 'token=<redacted>')
}

function tail(text, limit = 6000) {
  const value = redact(text)
  return value.length > limit ? value.slice(-limit) : value
}

function runCli(args, timeout = 120_000) {
  const result = spawnSync(executable, [cliEntry, ...args], {
    cwd: repoRoot,
    env: cleanEnv,
    encoding: 'utf8',
    timeout,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`dsh ${args.join(' ')} exited ${result.status}\n${tail(result.stdout)}\n${tail(result.stderr)}`)
  }
  return { stdout: result.stdout, stderr: result.stderr }
}

let child
let stderr = ''
try {
  const dshVersion = runCli(['--version'], 30_000).stdout.trim()
  if (process.env.DSH_EXPECT_VERSION && dshVersion !== process.env.DSH_EXPECT_VERSION) {
    throw new Error(`expected DSH ${process.env.DSH_EXPECT_VERSION}, runtime reports ${dshVersion}`)
  }
  // A shipped profile is initialized on first use. Dump once before linking
  // the plugin so this smoke also works on a brand-new temporary DSH_HOME.
  runCli(['--profile', 'web', '--dump-config'])
  const linked = runCli(['plugin', '--profile', 'web', 'add', `link:${repoRoot.replaceAll('\\', '/')}`])
  assert.match(redact(linked.stdout), new RegExp(pkg.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  const profile = JSON.parse(readFileSync(join(home, 'profiles', 'web', 'package.json'), 'utf8'))
  assert.ok(profile.dsh?.profile?.bundles?.includes(pkg.name), 'profile does not select the plugin bundle')
  assert.ok(profile.dependencies?.[pkg.name]?.startsWith('link:'), 'profile did not record the linked checkout')

  child = spawn(executable, [cliEntry, '--profile', 'web', '--no-open', '--host', '127.0.0.1', '--port', '0'], {
    cwd: repoRoot,
    env: cleanEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  child.stderr.on('data', (chunk) => { stderr += chunk })
  let stdout = ''
  const url = await new Promise((resolveUrl, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for DSH web banner\n${tail(stdout)}\n${tail(stderr)}`)), 30_000)
    child.stdout.on('data', (chunk) => {
      stdout += chunk
      const match = stdout.match(/dsh web: (https?:\/\/\S+)/)
      if (match) {
        clearTimeout(timer)
        resolveUrl(new URL(match[1]))
      }
    })
    child.once('exit', (code, signal) => {
      clearTimeout(timer)
      reject(new Error(`DSH web exited before it was ready: code=${code} signal=${signal}\n${tail(stdout)}\n${tail(stderr)}`))
    })
  })
  console.log(`DSH ${dshVersion}: web server ready; installing probe completed for ${pkg.name}@${pkg.version}`)

  // The bootstrap URL token is exchanged once for the owner session cookie.
  // It is never sent as a bearer token and never printed in this log.
  const bootstrap = await fetch(url, { redirect: 'manual' })
  await bootstrap.arrayBuffer()
  const setCookies = bootstrap.headers.getSetCookie()
  assert.ok(setCookies.length > 0, `DSH did not issue an owner session cookie (HTTP ${bootstrap.status})`)
  const cookie = setCookies.map((value) => value.split(';', 1)[0]).join('; ')
  const response = await fetch(new URL(HEALTH_PATH, url.origin), {
    headers: { accept: 'application/json', cookie },
    redirect: 'manual',
  })
  const text = await response.text()
  assert.equal(response.status, 200, `${HEALTH_PATH} returned HTTP ${response.status}: ${tail(text, 1000)}`)
  const state = JSON.parse(text)
  assert.equal(state.ok, true)
  // These two fields are supplied by the plugin's authenticated status route.
  // Their presence proves the Host half actually activated, not merely that a
  // package was installed or that its version declaration was accepted.
  assert.equal(typeof state.config?.pollIntervalMs, 'number')
  assert.equal(typeof state.scanning, 'boolean')
  console.log(`${pkg.name}@${pkg.version} answered ${HEALTH_PATH} on DSH ${dshVersion}; ${HEALTHY_TEXT} host active`)
} catch (error) {
  if (stderr.trim()) console.error(`DSH stderr:\n${tail(stderr)}`)
  throw error
} finally {
  if (child !== undefined && child.exitCode === null) {
    child.kill()
    await new Promise((done) => {
      const timer = setTimeout(done, 5000)
      child.once('exit', () => {
        clearTimeout(timer)
        done()
      })
    })
  }
  try {
    if (process.env.DSH_SMOKE_KEEP === '1') {
      console.error(`kept temporary DSH_HOME: ${home}`)
    } else {
      rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    }
  } catch (error) {
    console.error(`warning: could not remove temporary DSH_HOME ${home}: ${error.message}`)
  }
}
