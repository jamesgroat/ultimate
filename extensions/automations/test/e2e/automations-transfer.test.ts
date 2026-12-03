import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import type { JsonValue } from '@earendil-works/chord/json'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { fauxServer, temp, until } from '../../../../test/helpers.ts'
import { prepareChapterRequest } from '../../../../lib/chapters.ts'
import { Automations } from '../../server.ts'
import { SeedState, writeSeed } from '../../../dream/seed.ts'
import { Todos } from '../../../todos/server.ts'
import { context } from '../../../../server/harness.ts'
import type { Seed } from '../../../dream/types.shared.ts'
import type { Automation } from '../../types.shared.ts'

let app: Awaited<ReturnType<typeof fauxServer>> | undefined
afterEach(async () => {
  await app?.close()
  app = undefined
})

async function fixture() {
  const root = await temp('automation-transfer-')
  const home = join(root, 'home')
  const userHome = join(root, 'user')
  const agents = join(userHome, '.ultimate/agents')
  await mkdir(agents, { recursive: true })
  for (const name of ['watcher', 'ultimate'])
    await writeFile(
      join(agents, `${name}.md`),
      `---\nname: ${name}\ndescription: Test\nmodel: faux/faux-1\ntools: []\n${name === 'ultimate' ? 'resident: true\n' : ''}---\nTest.\n`,
    )
  const extension = join(root, '.ultimate/extensions/transfer-proof')
  await mkdir(extension, { recursive: true })
  await writeFile(join(extension, 'README.md'), 'Test chapter seam.\n')
  await writeFile(
    join(extension, 'server.ts'),
    `
import { AutomationsApi } from ${JSON.stringify(resolve('extensions/automations/api.ts'))}
import { buildSeed, applySeed } from ${JSON.stringify(resolve('extensions/dream/seed.ts'))}
export default function(host) { host.need(AutomationsApi); return { name: 'transfer-proof' } }
export const actions = {
  seed: async (_, { host }) => buildSeed(host, { chapter: 'next', learned: ['one', 'two', 'three'], handoff: 'Continue' }),
  apply: async (_, { host }) => applySeed(host),
}
`,
  )
  const options = {
    ultimateRoot: resolve('.'),
    projectRoot: root,
    userHome,
    home,
    localSetup: true,
  }
  app = await fauxServer(options)
  const invoke = (name: string, action: string, args: JsonValue = null) =>
    app!.extensions.invoke(name, action, args, new AbortController().signal)
  const folder = (id: string, chapter?: string) =>
    join(userHome, '.ultimate/automations', `${basename(home)}${chapter ? `@${chapter}` : ''}`, id)
  return { root, home, userHome, options, invoke, folder }
}
async function run(path: string, text: string) {
  await mkdir(join(path, 'state'), { recursive: true })
  await writeFile(join(path, 'run'), `#!/bin/sh\n${text}\n`)
  await chmod(join(path, 'run'), 0o700)
}

it('transfers enabled and paused user/project executables and state once without watcher setup', async () => {
  const f = await fixture()
  const caller = await app!.harness.createConversation(
    { ownership: { kind: 'ownerless' } },
    context,
  )
  const enabled = (await app!.extensions.invoke(
    'automations',
    'create',
    {
      name: 'Enabled',
      scope: 'user',
      ask: 'Wait',
      key: 'enabled-key',
      once: false,
      subscribers: ['@ultimate'],
    },
    new AbortController().signal,
    caller.id,
  )) as Automation
  await run(f.folder(enabled.id), 'echo tick >> "$AUTOMATION_STATE/ticks"; sleep 60')
  await f.invoke('automations', 'resume', { id: enabled.id })
  await until(async () =>
    (await readFile(join(f.folder(enabled.id), 'state/ticks'), 'utf8').catch(() => '')).includes(
      'tick',
    ),
  )
  const project = join(f.root, '.ultimate/automations/paused')
  await run(project, 'echo FIRE should-not-run')
  await writeFile(
    join(project, 'automation.json'),
    JSON.stringify({
      name: 'Paused',
      ask: 'Wait',
      once: true,
      schedule: 'every 1h',
      timeout: 60,
      agent: 'watcher',
      promptFile: 'prompt.md',
      subscribers: [],
      secrets: ['TEST_TOKEN'],
    }),
  )
  await writeFile(join(project, 'prompt.md'), 'Handle the event')
  await f.invoke('automations', 'list')
  await app!.harness.commit(async (tx) => {
    ;(await tx.doc(Automations)).automations.paused.key = 'paused-key'
  }, context)
  await mkdir(join(f.folder('paused'), 'state'), { recursive: true })
  await writeFile(join(f.folder('paused'), 'state/marker'), 'preserved')
  await f.invoke('automations', 'update', { id: 'paused', name: 'Paused renamed' })
  const seed = (await f.invoke('transfer-proof', 'seed')) as Seed
  expect(seed.transfers).toHaveLength(2)
  await app!.close()
  app = undefined
  await writeSeed(join(f.home, 'chapters/next'), seed)
  await prepareChapterRequest(f.home, 'next')()
  app = await fauxServer(f.options)
  await f.invoke('transfer-proof', 'apply')
  const get = async () => (await app!.harness.snapshot(Automations, context))!.automations
  expect(await app.harness.snapshot(SeedState, ROOT_CONVERSATION_ID, context)).toMatchObject({
    scripts: Object.fromEntries(
      seed.transfers!.map((t) => ['id' in t ? t.id : t.automation.id, { status: 'applied' }]),
    ),
  })
  await until(async () =>
    Object.values(await get()).some((a) => a.key === 'enabled-key' && a.script?.pid !== undefined),
  )
  const adopted = Object.values(await get()).find((a) => a.key === 'enabled-key')!
  expect(adopted).toMatchObject({ enabled: true, script: { once: false, state: 'running' } })
  await until(
    async () =>
      (await readFile(join(f.folder(adopted.id, 'next'), 'state/ticks'), 'utf8')).split('tick')
        .length === 3,
  )
  expect((await get()).paused).toMatchObject({
    enabled: false,
    key: 'paused-key',
    agent: 'watcher',
    prompt: 'Handle the event',
    subscribers: [],
    schedule: { kind: 'every', ms: 3600000 },
    script: { once: true, state: 'stopped', timeout: 60, secrets: ['TEST_TOKEN'] },
  })
  expect(await readFile(join(f.folder('paused', 'next'), 'state/marker'), 'utf8')).toBe('preserved')
  const watcherEntries = await app.harness.commit(
    async (tx) =>
      (await tx.scanEntries({ conversationId: adopted.script!.conversationId }, 100)).items,
    context,
  )
  expect(watcherEntries.filter((entry) => entry.kind.startsWith('automations.'))).toEqual([])
  const pid = adopted.script!.pid
  await app.harness.commit(async (tx) => {
    delete (await tx.doc(SeedState, ROOT_CONVERSATION_ID)).scripts
  }, context)
  await f.invoke('transfer-proof', 'apply')
  expect(Object.values(await get()).filter((a) => a.key === 'enabled-key')).toHaveLength(1)
  expect((await get())[adopted.id].script!.pid).toBe(pid)
  const receipt = await app.harness.snapshot(SeedState, ROOT_CONVERSATION_ID, context)
  expect(Object.values(receipt!.scripts!)).toEqual([{ status: 'applied' }, { status: 'applied' }])
})

it('records a failed transfer and one recreation to-do, including a missing project executable', async () => {
  const f = await fixture()
  const project = join(f.root, '.ultimate/automations/missing')
  await mkdir(project, { recursive: true })
  await writeFile(join(project, 'automation.json'), JSON.stringify({ ask: 'Wait' }))
  const seed = (await f.invoke('transfer-proof', 'seed')) as Seed
  await app!.close()
  app = undefined
  await writeSeed(join(f.home, 'chapters/next'), seed)
  await prepareChapterRequest(f.home, 'next')()
  app = await fauxServer(f.options)
  await f.invoke('transfer-proof', 'apply')
  await f.invoke('transfer-proof', 'apply')
  const receipt = await app.harness.snapshot(SeedState, ROOT_CONVERSATION_ID, context)
  expect(receipt!.scripts!.missing.status).toBe('failed')
  expect(
    JSON.stringify(await app.harness.snapshot(Todos, ROOT_CONVERSATION_ID, context)).match(
      /Chapter transfer failed/g,
    ),
  ).toHaveLength(1)
})

it('runs bounded scheduled checks quietly, fires only on stdout, and repairs failures', async () => {
  const f = await fixture()
  const caller = await app!.harness.createConversation(
    { ownership: { kind: 'ownerless' } },
    context,
  )
  const sub = (await app!.extensions.invoke(
    'automations',
    'create',
    {
      name: 'Check',
      ask: 'Inspect once',
      schedule: 'every 1s',
      timeout: 1,
      once: false,
      subscribers: ['@ultimate'],
    },
    new AbortController().signal,
    caller.id,
  )) as Automation
  await run(f.folder(sub.id), 'echo FIRE >&2; exit 0')
  await f.invoke('automations', 'resume', { id: sub.id })
  const get = async () => (await app!.harness.snapshot(Automations, context))!.automations[sub.id]
  await until(async () => (await get()).script!.exitCode === 0)
  expect((await get()).fires).toBe(0)
  expect((await get()).script!.state).toBe('running')
  await run(f.folder(sub.id), 'echo FIRE changed; exit 0')
  await until(async () => (await get()).fires > 0)
  await run(f.folder(sub.id), 'sleep 60')
  await until(async () => ['investigating', 'failed'].includes((await get()).script!.state))
  expect((await get()).script!.error).toContain('timeout')
  await until(async () =>
    app!.harness.commit(
      async (tx) =>
        (await tx.scanEntries({ conversationId: sub.script!.conversationId }, 100)).items.some(
          (entry) => entry.kind === 'automations.failed',
        ),
      context,
    ),
  )
  await f.invoke('automations', 'pause', { id: sub.id })
})

it('carries completed project once receipts and rearms running scripts through real chapter open and reopen', async () => {
  const f = await fixture()
  for (const [id, once] of [
    ['completed', true],
    ['armed', false],
  ] as const) {
    const project = join(f.root, '.ultimate/automations', id)
    await run(
      project,
      'if [ -f "$AUTOMATION_STATE/fired" ]; then echo quiet >&2; else echo saved > "$AUTOMATION_STATE/fired"; echo FIRE first; fi; sleep 60',
    )
    await writeFile(join(project, 'automation.json'), JSON.stringify({ ask: 'Watch', once }))
    await f.invoke('automations', 'list')
    await f.invoke('automations', 'resume', { id })
  }
  const get = async (id: string) =>
    (await app!.harness.snapshot(Automations, context))!.automations[id]
  await until(
    async () =>
      (await get('completed')).script!.state === 'done' && (await get('armed')).fires === 1,
  )
  const seed = (await f.invoke('transfer-proof', 'seed')) as Seed
  expect(seed.transfers!.map((t) => ('id' in t ? t.id : t.automation.id)).toSorted()).toEqual([
    'armed',
    'completed',
  ])
  await app!.close()
  app = undefined
  await writeSeed(join(f.home, 'chapters/next'), seed)
  await prepareChapterRequest(f.home, 'next')()
  for (let open = 0; open < 2; open++) {
    app = await fauxServer(f.options)
    await until(async () => !!(await get('armed')).script!.pid)
    expect(await get('completed')).toMatchObject({
      enabled: false,
      fires: 0,
      script: { once: true, state: 'done' },
    })
    for (const id of ['completed', 'armed'])
      expect(await readFile(join(f.folder(id, 'next'), 'state/fired'), 'utf8')).toBe('saved\n')
    await until(async () =>
      (await readFile(join(f.folder('armed', 'next'), 'output.log'), 'utf8')).includes('quiet'),
    )
    expect((await get('armed')).fires).toBe(0)
    expect(await app.harness.snapshot(SeedState, ROOT_CONVERSATION_ID, context)).toMatchObject({
      scripts: { completed: { status: 'applied' }, armed: { status: 'applied' } },
    })
    if (open === 1) {
      await f.invoke('automations', 'resume', { id: 'completed' })
      await until(async () =>
        (
          await readFile(join(f.folder('completed', 'next'), 'output.log'), 'utf8').catch(() => '')
        ).includes('quiet'),
      )
    }
    expect((await get('completed')).fires).toBe(0)
    await app.close()
    app = undefined
  }
})
