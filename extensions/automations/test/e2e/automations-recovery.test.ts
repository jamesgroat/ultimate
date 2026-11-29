import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { JsonValue } from '@earendil-works/chord/json'
import { fauxServer, prepareFauxServer, temp, until } from '../../../../test/helpers.ts'
import { context } from '../../../../server/harness.ts'
import { concludedIn } from '../../../conversations/projection.ts'
import { Automations } from '../../server.ts'
import type { Automation } from '../../types.shared.ts'

let app: Awaited<ReturnType<typeof fauxServer>> | undefined
afterEach(async () => {
  await app?.close()
  app = undefined
})
async function fixture() {
  const root = await temp('automation-recovery-')
  const home = join(root, 'home')
  const userHome = join(root, 'user')
  const agents = join(userHome, '.ultimate/agents')
  await mkdir(agents, { recursive: true })
  for (const name of ['watcher', 'ultimate'])
    await writeFile(
      join(agents, `${name}.md`),
      `---\nname: ${name}\ndescription: Test\nmodel: faux/faux-1\ntools: []\n${name === 'ultimate' ? 'resident: true\n' : ''}---\nTest.\n`,
    )
  const options = {
    ultimateRoot: resolve('.'),
    projectRoot: root,
    userHome,
    home,
    localSetup: true,
  }
  app = await fauxServer(options)
  const invoke = (action: string, args: JsonValue = null) =>
    app!.extensions.invoke('automations', action, args, new AbortController().signal)
  const project = async (id: string, manifest: object, script = 'exit 0') => {
    const folder = join(root, '.ultimate/automations', id)
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, 'automation.json'), JSON.stringify(manifest))
    await writeFile(join(folder, 'run'), `#!/bin/sh\n${script}\n`)
    await chmod(join(folder, 'run'), 0o700)
    return folder
  }
  return {
    options,
    invoke,
    project,
    runtime: (id: string) => join(userHome, '.ultimate/automations', basename(home), id),
  }
}

it('recovers an interrupted at check with durable ownership and never replays its completed FIRE', async () => {
  const f = await fixture()
  await f.project(
    'at-check',
    {
      ask: 'Inspect once',
      schedule: `at ${new Date(Date.now() + 1500).toISOString()}`,
      timeout: 30,
    },
    'echo started >> "$AUTOMATION_STATE/starts"\nwhile [ ! -f "$AUTOMATION_STATE/go" ]; do sleep 0.1; done\necho FIRE recovered',
  )
  await f.invoke('list')
  await f.invoke('resume', { id: 'at-check' })
  const get = async () =>
    (await app!.harness.snapshot(Automations, context))!.automations['at-check']
  await until(
    async () =>
      !!(await get()).script?.check &&
      (
        await readFile(join(f.runtime('at-check'), 'state/starts'), 'utf8').catch(() => '')
      ).includes('started'),
  )
  const check = (await get()).script!.check!
  const checkState = () => app!.harness.commit((tx) => tx.task(check), context)
  await until(async () => (await checkState())?.state.status === 'sleeping')
  expect((await get()).scheduler).toBeUndefined()
  await app!.close()
  app = undefined
  app = await fauxServer(f.options)
  await until(
    async () =>
      (await readFile(join(f.runtime('at-check'), 'state/starts'), 'utf8')).split('started')
        .length === 3,
  )
  expect((await get()).script!.check).toBe(check)
  await writeFile(join(f.runtime('at-check'), 'state/go'), 'finish')
  await until(async () => (await get()).fires === 1 && (await get()).script!.check === undefined)
  await until(async () => (await checkState())?.state.status === 'terminal')
  expect(await get()).toMatchObject({ enabled: false, script: { state: 'done' } })
  const watcher = (await get()).script!.conversationId
  await until(async () => (await app!.harness.commit(concludedIn, context)).has(watcher))
  await app.close()
  app = undefined
  app = await fauxServer(f.options)
  expect((await get()).fires).toBe(1)
  expect(
    (await readFile(join(f.runtime('at-check'), 'state/starts'), 'utf8')).split('started'),
  ).toHaveLength(3)
})

it('reconciles a committed pause whose process-finish effects were lost before restart', async () => {
  const f = await fixture()
  await f.project(
    'pause-check',
    {
      ask: 'Inspect once',
      schedule: `at ${new Date(Date.now() + 1500).toISOString()}`,
      timeout: 30,
    },
    'echo started >> "$AUTOMATION_STATE/starts"\nwhile [ ! -f "$AUTOMATION_STATE/go" ]; do sleep 0.1; done\necho FIRE resumed',
  )
  await f.invoke('list')
  await f.invoke('resume', { id: 'pause-check' })
  const get = async () =>
    (await app!.harness.snapshot(Automations, context))!.automations['pause-check']
  await until(
    async () =>
      !!(await get()).script?.check &&
      (
        await readFile(join(f.runtime('pause-check'), 'state/starts'), 'utf8').catch(() => '')
      ).includes('started'),
  )
  const check = (await get()).script!.check!
  await until(
    async () =>
      (await app!.harness.commit((tx) => tx.task(check), context))?.state.status === 'sleeping',
  )
  await app!.close()
  app = undefined
  const prepared = await prepareFauxServer(f.options)
  const parked = await prepared.host.open(false)
  try {
    await parked.harness.commit(async (tx) => {
      const sub = (await tx.doc(Automations)).automations['pause-check']
      sub.enabled = false
      sub.script!.state = 'stopped'
      expect(sub.script!.check).toBe(check)
      expect((await tx.task(check))!.state.status).toBe('sleeping')
    }, context)
  } finally {
    await parked.close()
  }
  const opened = await prepared.go()
  app = {
    ...prepared,
    ...opened,
    close: async () => {
      await prepared.vite.watcher.close()
      await prepared.close()
    },
  }
  expect(await get()).toMatchObject({ enabled: false, script: { state: 'stopped' } })
  expect((await get()).script!.check).toBeUndefined()
  await until(
    async () =>
      (await app!.harness.commit((tx) => tx.task(check), context))?.state.status === 'terminal',
  )
  expect(
    (await readFile(join(f.runtime('pause-check'), 'state/starts'), 'utf8')).split('started'),
  ).toHaveLength(2)
  await writeFile(join(f.runtime('pause-check'), 'state/go'), 'finish')
  await f.invoke('resume', { id: 'pause-check' })
  await until(async () => (await get()).fires === 1 && (await get()).script!.check === undefined)
  expect(
    (await readFile(join(f.runtime('pause-check'), 'state/starts'), 'utf8')).split('started'),
  ).toHaveLength(3)
  expect((await get()).script!.state).toBe('done')
  const watcher = (await get()).script!.conversationId
  await until(async () => (await app!.harness.commit(concludedIn, context)).has(watcher))
})

it('retires an aborted check and its process without replaying it on reopen', async () => {
  const f = await fixture()
  await f.project(
    'abort-check',
    {
      ask: 'Inspect once',
      schedule: `at ${new Date(Date.now() + 1500).toISOString()}`,
      timeout: 30,
    },
    'echo started >> "$AUTOMATION_STATE/starts"; sleep 60',
  )
  await f.invoke('list')
  await f.invoke('resume', { id: 'abort-check' })
  const get = async () =>
    (await app!.harness.snapshot(Automations, context))!.automations['abort-check']
  await until(async () => !!(await get()).script?.pid && !!(await get()).script?.check)
  await until(async () =>
    (
      await readFile(join(f.runtime('abort-check'), 'state/starts'), 'utf8').catch(() => '')
    ).includes('started'),
  )
  const check = (await get()).script!.check!
  await app!.harness.abortTask(check, context)
  await until(
    async () =>
      (await get()).script!.check === undefined && (await get()).script!.pid === undefined,
  )
  await until(
    async () =>
      (await app!.harness.commit((tx) => tx.task(check), context))?.state.status === 'terminal',
  )
  const starts = await readFile(join(f.runtime('abort-check'), 'state/starts'), 'utf8')
  await app!.close()
  app = undefined
  app = await fauxServer(f.options)
  expect((await get()).script!.check).toBeUndefined()
  expect((await get()).script!.pid).toBeUndefined()
  expect(await readFile(join(f.runtime('abort-check'), 'state/starts'), 'utf8')).toBe(starts)
})

it('settles check ownership when an ask update resets the running process', async () => {
  const f = await fixture()
  await f.project(
    'reset-check',
    {
      ask: 'Inspect once',
      schedule: `at ${new Date(Date.now() + 1500).toISOString()}`,
      timeout: 30,
    },
    'sleep 60',
  )
  await f.invoke('list')
  await f.invoke('resume', { id: 'reset-check' })
  const get = async () =>
    (await app!.harness.snapshot(Automations, context))!.automations['reset-check']
  await until(async () => !!(await get()).script?.pid && !!(await get()).script?.check)
  const check = (await get()).script!.check!
  await f.invoke('update', { id: 'reset-check', ask: 'Inspect a different condition' })
  await until(async () => (await get()).script!.check === undefined)
  await until(
    async () =>
      (await app!.harness.commit((tx) => tx.task(check), context))?.state.status === 'terminal',
  )
  expect((await get()).script!.check).toBeUndefined()
  expect((await get()).script!.ask).toBe('Inspect a different condition')
})

it('isolates an unreadable prompt file to its manifest and reports it without breaking discovery', async () => {
  const f = await fixture()
  await f.project('valid', { ask: 'Watch valid' })
  await f.project('broken', { ask: 'Watch broken', promptFile: 'missing.md' })
  const list = (await f.invoke('list')) as Automation[]
  expect(list.some((a) => a.id === 'valid')).toBe(true)
  expect(list.some((a) => a.id === 'broken')).toBe(false)
  expect(await app!.extensions.info.diagnostics()).toContain(
    'Automation broken: invalid automation.json',
  )
})

it('persists a combined name and schedule update when a project script had no schedule', async () => {
  const f = await fixture()
  const folder = await f.project('updated', { name: 'Before', ask: 'Inspect' })
  await f.invoke('list')
  await f.invoke('update', { id: 'updated', name: 'After', schedule: 'every 1h', timeout: 60 })
  const list = (await f.invoke('list')) as Automation[]
  expect(list.find((a) => a.id === 'updated')).toMatchObject({
    name: 'After',
    schedule: { kind: 'every', ms: 3600000 },
    script: { timeout: 60 },
  })
  expect(JSON.parse(await readFile(join(folder, 'automation.json'), 'utf8'))).toMatchObject({
    name: 'After',
    schedule: { kind: 'every', ms: 3600000 },
    timeout: 60,
  })
})
