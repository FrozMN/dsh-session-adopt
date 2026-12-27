#!/usr/bin/env node
/** CLI used by the scheduled DSH upstream watcher. */
import { appendFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { applyPreparedUpdate, planUpdate, resolveTarget } from './dsh-watch-lib.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

function parseCli(argv) {
  const [command, ...rest] = argv
  const options = {}
  for (let index = 0; index < rest.length; index += 1) {
    const argument = rest[index]
    if (!argument.startsWith('--')) throw new Error(`unexpected argument: ${argument}`)
    const equals = argument.indexOf('=')
    if (equals !== -1) {
      options[argument.slice(2, equals)] = argument.slice(equals + 1)
    } else {
      const value = rest[index + 1]
      if (value === undefined || value.startsWith('--')) throw new Error(`missing value for ${argument}`)
      options[argument.slice(2)] = value
      index += 1
    }
  }
  return { command, options }
}

function writeOutputs(values) {
  const lines = Object.entries(values).map(([key, value]) => `${key}=${String(value).replace(/\r?\n/g, ' ')}\n`).join('')
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, lines)
  const printable = Object.fromEntries(Object.entries(values).filter(([key]) => !key.startsWith('_')))
  console.log(JSON.stringify(printable, null, 2))
}

try {
  const { command, options } = parseCli(process.argv.slice(2))
  if (command === 'resolve') {
    const target = await resolveTarget({ channel: options.channel ?? 'stable', version: options.version ?? '' })
    writeOutputs({
      version: target.version,
      channel: target.channel,
      dist_tag: target.distTag ?? 'explicit',
      _summary: `DSH ${target.version} (${target.channel}${target.distTag ? ` → npm ${target.distTag}` : ''})`,
    })
  } else if (command === 'prepare') {
    if (!options.target) throw new Error('prepare requires --target <exact DSH version>')
    const plan = planUpdate(repoRoot, options.target)
    if (plan.needsUpdate) applyPreparedUpdate(plan)
    writeOutputs({
      needs_update: plan.needsUpdate,
      action: plan.action,
      reason: plan.reason ?? '',
      target: plan.target,
      old_plugin_version: plan.oldPluginVersion ?? plan.newPluginVersion ?? '',
      new_plugin_version: plan.newPluginVersion ?? '',
      old_range: plan.oldRange,
      new_range: plan.newRange,
      tested: JSON.stringify(plan.tested),
      _summary: plan.needsUpdate
        ? `Prepared compatibility release ${plan.oldPluginVersion} → ${plan.newPluginVersion} for DSH ${plan.target}`
        : `No compatibility update needed: ${plan.reason}`,
    })
  } else {
    throw new Error(`unknown command ${JSON.stringify(command)}; use resolve or prepare`)
  }
} catch (error) {
  console.error(`dsh-watch: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}
