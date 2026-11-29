import { constants } from 'node:fs'
import { access, cp, lstat, mkdir, readdir, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isMissing } from '../../lib/errors.shared.ts'
import type { Automation } from './types.shared.ts'

export type ScriptTransfer = {
  automation: Automation
  source: string
  state: string
  error?: string
}

export type LegacyScriptTransfer = {
  id: string
  name: string
  source: string
  automation: Pick<Automation, 'name' | 'schedule' | 'prompt' | 'agent' | 'model' | 'thinking'> & {
    script: Pick<NonNullable<Automation['script']>, 'ask' | 'once' | 'secrets' | 'timeout'>
  }
  subscribers: string[]
  error?: string
}

async function exists(path: string) {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if (!isMissing(error)) throw error
    return false
  }
}
async function regularTree(path: string): Promise<void> {
  const entry = await lstat(path)
  if (entry.isDirectory()) {
    for (const name of await readdir(path)) await regularTree(join(path, name))
  } else if (!entry.isFile() || entry.nlink !== 1)
    throw new Error(`Unsupported script state: ${path}`)
}
export async function copyScript(transfer: ScriptTransfer, destination: string) {
  const root = dirname(destination)
  const staged = join(root, '.transfer')
  if (await exists(destination)) return
  if (transfer.automation.scope !== 'project')
    for (const entry of await readdir(dirname(transfer.source)))
      if (!['run', 'state', 'pid', 'output.log'].includes(entry))
        throw new Error(`Unsupported script file: ${join(dirname(transfer.source), entry)}`)
  const executable = await lstat(transfer.source)
  if (!executable.isFile() || executable.nlink !== 1)
    throw new Error(`Script must be a regular, unlinked file: ${transfer.source}`)
  await access(transfer.source, constants.X_OK)
  if (await exists(transfer.state)) await regularTree(transfer.state)
  await mkdir(root, { recursive: true })
  await rm(staged, { recursive: true, force: true })
  await mkdir(join(staged, 'state'), { recursive: true })
  if (await exists(transfer.state))
    await cp(transfer.state, join(staged, 'state'), { recursive: true })
  await cp(transfer.source, join(staged, 'run'))
  await rm(join(root, 'state'), { recursive: true, force: true })
  await rename(join(staged, 'state'), join(root, 'state'))
  await rename(join(staged, 'run'), destination)
  await rm(staged, { recursive: true, force: true })
}
