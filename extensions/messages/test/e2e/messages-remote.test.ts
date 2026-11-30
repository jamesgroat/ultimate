import { mkdir, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai/providers/faux'
import type { FauxResponseFactory } from '@earendil-works/pi-ai/providers/faux'
import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import type { ConversationId } from '@earendil-works/pi-durable'
import { afterAll, expect, it } from 'vitest'
import { context } from '../../../../server/harness.ts'
import { Messages } from '../../api.ts'
import { fauxServer, post, removeTemp, sourceCopy, temp, until } from '../../../../test/helpers.ts'

type Server = Awaited<ReturnType<typeof fauxServer>>
const servers: Server[] = []
const homes: string[] = []
afterAll(async () => {
  // Capture both lists before close can yield to another test's setup.
  const closing = servers.splice(0)
  const taken = homes.splice(0)
  await Promise.all(closing.map((server) => server.close()))
  for (const home of taken) await removeTemp(home)
})
const textOf = (content: unknown) =>
  typeof content === 'string'
    ? content
    : ((content as { type: string; text?: string }[]) ?? [])
        .flatMap((part) => (part.type === 'text' ? [part.text!] : []))
        .join('')

/** One faux Ultimate whose @ultimate runs the codemode in `TELL <code>` inputs and echoes anything else. */
async function ultimate(userHome: string, ultimateRoot: string, name: string) {
  const projectRoot = join(userHome, name)
  await mkdir(join(projectRoot, '.ultimate'), { recursive: true })
  await writeFile(join(projectRoot, '.ultimate/settings.json'), '{"summaryModel":"unavailable/x"}')
  const home = join(userHome, '.ultimate/projects', `${name}-1`)
  const server = await fauxServer({ ultimateRoot, projectRoot, home, userHome })
  servers.push(server)
  // The supervisor writes these; `ultimate.projects()` finds a running instance through them.
  await writeFile(
    join(home, 'project.json'),
    JSON.stringify({ root: projectRoot, name: basename(projectRoot) }),
  )
  await writeFile(
    join(home, 'ultimate.lock'),
    JSON.stringify({ pid: process.pid, port: Number(new URL(server.url).port) }),
  )
  const seen: string[] = []
  const route: FauxResponseFactory = (transcript) => {
    server.host.faux!.appendResponses([route])
    const last = transcript.messages.findLast((message) => message.role !== 'system')!
    const text = textOf(last.content)
    seen.push(text)
    const lines = text.split('\n')
    const command = text.startsWith('Message from')
      ? lines[lines[1].startsWith('request {') ? 2 : 1]
      : text
    if (last.role === 'user' && command.startsWith('TELL '))
      return fauxAssistantMessage([fauxToolCall('codemode', { code: command.slice(5) })], {
        stopReason: 'toolUse',
      })
    const request = /Agent request (\d+)/.exec(text)
    if (last.role === 'user' && command.startsWith('ASKSTANDING ') && request)
      return fauxAssistantMessage(
        [
          fauxToolCall('codemode', {
            code: `await tools.request({ id: ${Number(request[1])}, action: 'reply', text: 'Branch started' }); return await tools.message({ to: '#${Number(command.slice(12))}', text: 'FINALONLY branch request' })`,
          }),
        ],
        { stopReason: 'toolUse' },
      )
    if (last.role === 'user' && request && !text.includes('FINALONLY'))
      return fauxAssistantMessage(
        [
          fauxToolCall('request', {
            id: Number(request[1]),
            action: 'reply',
            text: `Answer from ${name}`,
          }),
        ],
        { stopReason: 'toolUse' },
      )
    return fauxAssistantMessage(last.role === 'toolResult' ? 'Told.' : `Answer from ${name}`)
  }
  server.host.faux!.setResponses([route])
  const agent = (
    await post(server, '/api/extensions/subagents/actions/standing', {
      args: { name: 'ultimate' },
    })
  ).data.result as ConversationId
  const log = async () =>
    (await server.harness.snapshot(Messages, ROOT_CONVERSATION_ID, context))?.messages ?? []
  return { server, agent, seen, log }
}

it('keeps a branch request open until explicit reply and never routes a user final down after one-way progress', async () => {
  const userHome = await temp('ultimate-branch-request-')
  homes.push(userHome)
  const ultimateRoot = await sourceCopy(userHome)
  const a = await ultimate(userHome, ultimateRoot, 'branch-runtime')
  const settledMessageFlow = async () => {
    const noMessageTasks = () =>
      a.server.harness.commit(async (tx) => {
        for (const kind of ['board.route', 'board.delivery', 'board.settle'])
          for (const status of ['pending', 'running', 'waiting', 'sleeping', 'completing'] as const)
            if ((await tx.scanTasks({ kind, status }, 1)).items.length) return false
        return true
      }, context)
    await until(async () => {
      if (!(await noMessageTasks())) return false
      await a.server.harness.waitForIdle(context)
      return noMessageTasks()
    })
  }
  const standing = (await a.server.harness.conversation(a.agent, context))!
  const prompt = `ASKSTANDING ${a.agent}`
  await (
    await standing.submit(
      {
        type: 'input',
        content: `TELL return await tools.branch({ prompt: ${JSON.stringify(prompt)}, isolated: false })`,
      },
      context,
    )
  ).wait(context)
  const created = (await standing.context(context)).entries.findLast(
    (entry) => entry.kind === 'pi.tool-result',
  )
  expect(textOf(created?.model?.[0]?.content)).toContain('started')
  const started = (await a.log()).find(
    (message) => message.from === a.agent && message.reply && typeof message.to === 'number',
  )!
  await until(
    async () => (await a.log()).find((message) => message.id === started.id)?.state !== 'sent',
  )
  const startedBranch = (await a.server.harness.conversation(
    started.to as ConversationId,
    context,
  ))!
  await startedBranch.waitForIdle(context)
  expect({
    request: (await a.log()).find(
      (message) => message.to === a.agent && message.text === 'FINALONLY branch request',
    ),
    toolResults: (await startedBranch.context(context)).entries
      .filter((entry) => entry.kind === 'pi.tool-result')
      .map((entry) => entry.model),
  }).toMatchObject({ request: expect.anything() })
  await a.server.harness.waitForIdle(context)
  const request = (await a.log()).find(
    (m) => m.to === a.agent && m.text === 'FINALONLY branch request',
  )!
  const branch = (await a.server.harness.conversation(request.from as ConversationId, context))!
  expect(request.state).toBe('delivered')
  expect((await a.log()).filter((m) => m.re === request.id)).toHaveLength(0)
  await (
    await standing.submit(
      {
        type: 'input',
        content: `TELL return await tools.request({ id: ${request.id}, action: 'reply', text: 'Explicit branch result' })`,
      },
      context,
    )
  ).wait(context)
  await until(async () =>
    (await a.log()).some((m) => m.re === request.id && m.text === 'Explicit branch result'),
  )
  await a.server.harness.waitForIdle(context)
  expect((await a.log()).find((m) => m.id === request.id)!.state).toBe('answered')
  await (
    await branch.submit(
      {
        type: 'input',
        content: `TELL return await tools.message({ to: '#${a.agent}', text: 'Progress only', reply: false })`,
      },
      context,
    )
  ).wait(context)
  await settledMessageFlow()
  const before = (await branch.context(context)).entries.filter(
    (entry) => entry.kind === 'pi.assistant',
  ).length
  await (
    await standing.submit({ type: 'input', content: 'Unrelated user question' }, context)
  ).wait(context)
  await settledMessageFlow()
  expect(
    (await branch.context(context)).entries.filter((entry) => entry.kind === 'pi.assistant'),
  ).toHaveLength(before)
  await (
    await standing.submit(
      {
        type: 'input',
        content: `TELL return await tools.message({ to: '#${branch.id}', text: 'One-way guidance', reply: false })`,
      },
      context,
    )
  ).wait(context)
  await settledMessageFlow()
  const guidanceEntries = (await branch.context(context)).entries
  const afterGuidance = guidanceEntries.filter((entry) => entry.kind === 'pi.assistant').length
  const pendingAtGuidance = (await a.server.harness.inspect(context)).tasks
    .filter(({ record }) => record.kind.startsWith('board.'))
    .map(({ record }) => ({ id: record.id, kind: record.kind, input: record.input }))
  console.log('pending after settled message flow', JSON.stringify(pendingAtGuidance))
  await (
    await standing.submit({ type: 'input', content: 'Another unrelated user question' }, context)
  ).wait(context)
  await settledMessageFlow()
  const afterEntries = (await branch.context(context)).entries
  expect({
    assistantCount: afterEntries.filter((entry) => entry.kind === 'pi.assistant').length,
    pendingAtGuidance,
    extraEntries: afterEntries
      .filter((entry) => entry.id > guidanceEntries.at(-1)!.id)
      .map((entry) => ({
        id: entry.id,
        kind: entry.kind,
        data: entry.data,
        input: entry.input,
        model: entry.model?.map((message) => ({
          role: message.role,
          text: textOf(message.content),
        })),
      })),
  }).toMatchObject({ assistantCount: afterGuidance })
  expect(afterEntries.filter((entry) => entry.kind === 'pi.assistant')).toHaveLength(afterGuidance)
})

it('keeps a runtime request open through final prose and one-way progress until explicit reply', async () => {
  const userHome = await temp('ultimate-request-')
  homes.push(userHome)
  const ultimateRoot = await sourceCopy(userHome)
  const a = await ultimate(userHome, ultimateRoot, 'asker')
  const b = await ultimate(userHome, ultimateRoot, 'worker')
  const asker = (await a.server.harness.conversation(a.agent, context))!
  const worker = (await b.server.harness.conversation(b.agent, context))!
  await (
    await asker.submit(
      {
        type: 'input',
        content: `TELL return await tools.tell({ project: 'worker', text: 'FINALONLY' })`,
      },
      context,
    )
  ).wait(context)
  await until(async () =>
    (await b.log()).some((m) => m.from === 'remote' && m.state === 'delivered'),
  )
  await b.server.harness.waitForIdle(context)
  const request = (await b.log()).find((m) => m.from === 'remote')!
  expect(request.state).toBe('delivered')
  expect((await a.log()).some((m) => m.re !== undefined)).toBe(false)
  await (
    await worker.submit(
      {
        type: 'input',
        content: `TELL return await tools.tell({ project: 'asker', text: 'Progress only', reply: false })`,
      },
      context,
    )
  ).wait(context)
  await a.server.harness.waitForIdle(context)
  expect((await b.log()).find((m) => m.id === request.id)!.state).toBe('delivered')
  await (
    await worker.submit(
      {
        type: 'input',
        content: `TELL return await tools.request({ id: ${request.id}, action: 'reply', text: 'Explicit result' })`,
      },
      context,
    )
  ).wait(context)
  await until(async () =>
    (await a.log()).some((m) => m.re !== undefined && m.text === 'Explicit result'),
  )
  expect((await b.log()).find((m) => m.id === request.id)!.state).toBe('answered')
})

it('tells another running Ultimate, whose @ultimate answers back as a reply', async () => {
  const userHome = await temp('ultimate-remote-')
  homes.push(userHome)
  const ultimateRoot = await sourceCopy(userHome)
  const a = await ultimate(userHome, ultimateRoot, 'alpha')
  const b = await ultimate(userHome, ultimateRoot, 'beta')
  const conversation = (await a.server.harness.conversation(a.agent, context))!
  await (
    await conversation.submit(
      {
        type: 'input',
        content: `TELL return await tools.tell({ project: 'beta', text: 'Start a branch that does X' })`,
      },
      context,
    )
  ).wait(context)
  // B's @ultimate got it, from A's Ultimate, and nothing else of B's did.
  await until(async () =>
    (await b.log()).some((m) => m.from === 'remote' && m.state === 'answered'),
  )
  const received = (await b.log()).find((m) => m.from === 'remote')!
  expect(received).toMatchObject({ to: b.agent, reply: true, remote: { project: 'alpha' } })
  expect(b.seen.some((text) => text.startsWith('Message from @ultimate@alpha on '))).toBe(true)
  // A's @ultimate gets B's answer as a reply to its message, which expects none.
  await until(async () => (await a.log()).some((m) => m.from === 'remote' && m.re !== undefined))
  const [told] = (await a.log()).filter((m) => m.to === 'remote')
  expect(told).toMatchObject({
    from: a.agent,
    state: 'answered',
    remote: { project: 'beta', id: received.id },
  })
  expect((await a.log()).find((m) => m.from === 'remote')).toMatchObject({
    to: a.agent,
    re: told.id,
    reply: false,
    text: 'Answer from beta',
  })
  await until(() =>
    a.seen.some(
      (text) =>
        text.startsWith(`Reply from @ultimate@beta on `) && text.includes('Answer from beta'),
    ),
  )
  // The reply ends there: B's log holds one message from A and its one answer, nothing more travels.
  await a.server.harness.waitForIdle(context)
  await b.server.harness.waitForIdle(context)
  expect((await b.log()).filter((m) => m.to === 'remote' || m.from === 'remote')).toHaveLength(2)
})
