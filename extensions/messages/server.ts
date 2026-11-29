import { parseEntryId, parseConversationId } from '../../lib/ids.shared.ts'
import type {
  ConversationId,
  GenerationResult,
  TaskId,
  Tx,
  EntryId,
} from '@earendil-works/pi-durable'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { bool, obj, opt, str } from '@earendil-works/pi-schema'
import {
  defineExtension,
  defineTool,
  GenerationTask,
  defineTask,
  hook,
  hookTask,
  ToolTask,
  LiveDoc,
  ROOT_CONVERSATION_ID,
  section,
} from '@earendil-works/pi-durable'
import type { ActionContext } from '../../server/actions.ts'
import type { ExtensionHost } from '../../server/extensions.ts'
import { Branches, WorkspacesApi } from '../workspaces/api.ts'
import { Standing, SubagentsApi } from '../subagents/api.ts'
import { LineageApi, Replies } from '../lineage/api.ts'
import { Judgements, Messages, MessagesApi, MessageSent } from './api.ts'
import { gist, openQuestion, openQuestionsNote, questionsParameter } from './questions.ts'
import { callerOf } from './caller.shared.ts'
import { AskAnswers, answerText } from './answer.ts'
import { judge } from './judge.ts'
import { claimNudge, decisionProse, Nudged } from './nudge.ts'
import { CallerAction, SettleAction } from './refs.ts'
import type { Via } from './refs.ts'
import { implementAction } from '../../lib/actions.ts'
import { isOwed } from '../../lib/message-state.shared.ts'
import { imagesParameter, SCAN_PAGE } from './images.ts'
import { owed, parentOf, Serving, Started, starterOf } from './addresses.ts'
import { Concluded } from '../conversations/api.ts'
import { dropped } from './outcomes.ts'
import { delivery, reconcileOutputs, retireOutput, settle, submitOutput } from './delivery.ts'
import { receiptOf, send } from './send.ts'
import type { Device } from '../../shared/events.ts'
import type { Context } from '@earendil-works/chord/context'
import { branchesConcluded, reported, route, working } from './route.ts'
import {
  dismissTell,
  projectsSection,
  remoteAction,
  remoteReplyAction,
  tellTask,
  tell,
} from './remote.ts'
import { branchTool } from './branch.ts'
import { requestTool, requestNudge } from './request.ts'
import { remoteProgress } from './progress.ts'
import { safeToRerun } from '../../lib/replay.ts'

const EVENTS_PER_PAGE = 5000
export { gist, openQuestionsNote } from './questions.ts'
export const docs = [Messages, Started, Serving, Judgements]

async function openMessage(host: ExtensionHost, messageId: number, ctx: Context) {
  const log = await host.harness().snapshot(Messages, ROOT_CONVERSATION_ID, ctx)
  const message = log?.messages.find((m) => m.id === messageId)
  if (!message || !openQuestion(message)) throw new Error('These questions are no longer open')
  return message
}

async function answer(
  host: ExtensionHost,
  messageId: number,
  text: string,
  ctx: Context,
  options: {
    device?: Device
    via?: { via: Via; primary: number }
    call?: { taskId: TaskId; callId: string }
  } = {},
) {
  if (options.call) {
    const id = await receiptOf(host, options.call, ctx)
    if (id !== undefined) return id
  }
  const message = await openMessage(host, messageId, ctx)

  const settledOwnQuestionWithoutWake =
    options.via !== undefined && message.from === options.via.primary
  return send(
    host,
    'user',
    {
      to: `#${message.from}`,
      text,
      re: messageId,
      ...(settledOwnQuestionWithoutWake ? { reply: false } : {}),
    },
    ctx,
    {
      answerId: messageId,
      ...options.call,
      ...(settledOwnQuestionWithoutWake ? { note: true } : {}),
      device: options.device,
      ...(options.via ? { via: options.via.via } : {}),
    },
  )
}

async function dismiss(
  host: ExtensionHost,
  messageId: number,
  ctx: Context,
  options: {
    device?: Device
    via?: Via
    reason?: string
    call?: { taskId: TaskId; callId: string }
  } = {},
) {
  if (options.call) {
    const id = await receiptOf(host, options.call, ctx)
    if (id !== undefined) return id
  }
  const message = await openMessage(host, messageId, ctx)
  const { reason, call, ...rest } = options

  return send(
    host,
    'user',
    {
      to: `#${message.from}`,
      text: reason
        ? `Your question (message ${messageId}) is closed without an answer: ${reason}\nAsk again only if it still matters.`
        : `The user dismissed your question (message ${messageId}): ${gist(message)}\nIt is closed without an answer; ask again only if it still matters.`,
      reply: false,
      re: messageId,
      dismiss: true,
    },
    ctx,
    { answerId: messageId, note: true, ...call, ...rest },
  )
}

async function userRunInput(host: ExtensionHost, id: ConversationId, ctx: Context) {
  const run = (await host.harness().snapshot(LiveDoc, id, ctx))?.run
  let found: EntryId | undefined
  for (const submission of run?.inputs ?? []) {
    const record = await (await host.harness().submission(submission, ctx))?.status(ctx)
    if (record?.type !== 'input' || record.entry === undefined) continue
    const entry = await host.harness().commit((tx) => tx.entry(record.entry!), ctx)
    if (entry?.kind === 'pi.user') found = entry.id
  }
  return found
}

export const actions = {
  [CallerAction.name]: implementAction(CallerAction, async (args, { host }) => {
    const { conversation, call } = (args ?? {}) as Record<string, unknown>
    if (!Number.isSafeInteger(conversation) || (conversation as number) < 1)
      throw new Error('conversation must be a conversation id')
    if (typeof call !== 'string' || !call) throw new Error('call must be a tool call id')

    const scriptParentCallId = call.split('/')[0]
    return host.harness().commit(async (tx) => {
      let cursor: Parameters<Tx['scanEntries']>[2]
      do {
        const page = await tx.scanEntries(
          { conversationId: parseConversationId(Number(conversation)) },
          SCAN_PAGE,
          cursor,
        )
        const found = callerOf(page.items, scriptParentCallId)
        if (found) return { entry: found.id }
        cursor = page.next
      } while (cursor !== undefined)
      return {}
    }, BACKGROUND_CONTEXT)
  }),
  settle: implementAction(SettleAction, async (args, { host, conversationId }) => {
    const { messageId, text, dismiss: closing } = (args ?? {}) as Record<string, unknown>
    if (!Number.isSafeInteger(messageId)) throw new Error('messageId must be a message id')
    if (typeof text !== 'string' || !text.trim())
      throw new Error("text must hold the user's answer, or why the question no longer matters")
    if (closing !== undefined && typeof closing !== 'boolean')
      throw new Error('dismiss must be a boolean')
    const ctx = BACKGROUND_CONTEXT
    const primary = (await host.harness().snapshot(Standing, ROOT_CONVERSATION_ID, ctx))?.ultimate
    if (conversationId === undefined || conversationId !== primary)
      throw new Error("Only @ultimate settles the user's questions")
    const log = await host.harness().snapshot(Messages, ROOT_CONVERSATION_ID, ctx)
    if (log?.messages.some((m) => m.id === messageId && m.to === 'remote')) {
      if (!closing) throw new Error('A request to another project closes only with dismiss: true')
      return { id: await dismissTell(host, primary, messageId as number, text.trim(), ctx) }
    }
    const asked = log?.messages.find((m) => m.id === messageId)
    if (!asked) throw new Error(`Unknown message ${messageId as number}`)
    if (asked.to === 'user' && (asked.state === 'answered' || asked.state === 'dismissed')) {
      const reply = log!.messages.find(
        (m) => m.re === messageId && m.from === 'user' && !m.clarifies,
      )
      if (reply)
        return {
          id: reply.id,
          alreadySettled: true as const,
          state: asked.state,
          answer: reply.text,
        }
    }
    const entry = await userRunInput(host, conversationId, ctx)
    const via = { conversation: conversationId, ...(entry === undefined ? {} : { entry }) }
    return {
      id: closing
        ? await dismiss(host, messageId as number, ctx, { via, reason: text.trim() })
        : await answer(host, messageId as number, text.trim(), ctx, { via: { via, primary } }),
    }
  }),
  remoteProgress,
  remote: remoteAction,
  remoteReply: remoteReplyAction,
  async addresses(_args: unknown, { host }: ActionContext) {
    const agents = await host.need(SubagentsApi).residents(BACKGROUND_CONTEXT)
    const index = await host.harness().snapshot(Standing, ROOT_CONVERSATION_ID, BACKGROUND_CONTEXT)
    const conversations = host
      .conversations()
      .filter((c) => !c.parentConversationId)
      .toSorted((a, b) => (b.inputAt ?? b.id) - (a.inputAt ?? a.id))
      .slice(0, 50)
    return {
      agents: agents.map((a) => ({
        ...a,
        ...(index?.[a.name] === undefined ? {} : { id: index[a.name] }),
      })),
      conversations,
    }
  },
}

export const pollActions = ['remoteProgress']
export const userActions = ['remote', 'remoteReply']
export default function messages(host: ExtensionHost) {
  host.need(LineageApi)
  host.need(SubagentsApi)
  host.need(WorkspacesApi)
  host.onOpen(() => host.harness().commit((tx) => reconcileOutputs(host, tx), BACKGROUND_CONTEXT))

  host.react(
    'branch-owner-concluded',
    [Concluded],
    async (tx, event) => {
      if (!Concluded.is(event)) return
      await branchesConcluded(host, tx, event.data.conversations, event.data.by, event.id)
    },
    { from: 'now' },
  )

  host.implement(Branches, {
    starter: (id, ctx) => starterOf(host, id, ctx),
    working: (tx, id) => working(tx, id),
    reserveLanding: async (tx, id, result) => {
      const { owners } = await tx.doc(Serving, ROOT_CONVERSATION_ID)
      const reservation = `landing:${result}` as const
      for (const { owner, pending } of Object.values(owners))
        if (owner.kind === 'branch' && owner.id === id && !pending.includes(reservation))
          pending.push(reservation)
    },
    retireLanding: async (tx, result) => {
      const by = (await tx.doc(Standing, ROOT_CONVERSATION_ID)).ultimate
      if (by !== undefined)
        await retireOutput(host, tx, by, `landing:${result}`, 'The landing card was not delivered')
    },
    submitLanding: async (tx, to, input, id, result) => {
      await submitOutput(host, tx, to, input, { kind: 'branch', id }, `#${id}`, `landing:${result}`)
    },
  })
  host.implement(Replies, {
    replied: async (from, to, entry, ctx) =>
      host.harness().commit(async (tx) => {
        for (const message of (await tx.doc(Messages, ROOT_CONVERSATION_ID)).messages) {
          if (message.from !== from || message.to !== to) continue
          if (message.answer === entry) return true
          if (message.replyRun === undefined) continue
          const run = await tx.submission(message.replyRun)
          if (run?.type === 'input' && run.status === 'done' && run.answer === entry) return true
        }
        return false
      }, ctx),
    messaged: async (from, after) => {
      const found = new Set<ConversationId>()
      for (let since = after; ;) {
        const page = await host.eventLog.recent({
          events: [MessageSent],
          since,
          order: 'ascending',
          limit: EVENTS_PER_PAGE,
        })
        for (const { data } of page)
          if (data.from === from && typeof data.to === 'number' && data.to !== from)
            found.add(data.to)
        if (page.length < EVENTS_PER_PAGE) return [...found]
        since = page.at(-1)!.id
      }
    },
  })
  host.implement(MessagesApi, {
    answer: (messageId, text, ctx, device, call) =>
      answer(host, messageId, text, ctx, { device, call }),
    openQuestions: async (ctx) =>
      (
        (await host.harness().snapshot(Messages, ROOT_CONVERSATION_ID, ctx))?.messages ?? []
      ).flatMap((m) =>
        openQuestion(m) && typeof m.from === 'number'
          ? [{ message: m.id, conversation: m.from, at: m.at, text: gist(m) }]
          : [],
      ),
    dismiss: (messageId, ctx, device, call) => dismiss(host, messageId, ctx, { device, call }),
    send: (from, input, requestId, ctx) => send(host, from, input, ctx, { requestId }),
    answerText,
    tell: (from, input, ctx) => tell(host, from, input, ctx),
    owed: (tx, to, automation) => owed(host, tx, to, automation),
    submitFire: (tx, to, input, { id, name }) =>
      submitOutput(host, tx, to, input, { kind: 'automation', id }, `automation ${id} "${name}"`),
    dropped: (tx, id, source, why) => dropped(host, tx, { kind: 'automation', id }, source, why),
  })
  const observeRun = async (
    conversationId: ConversationId,
    generation: TaskId,
    ctx: Context,
    terminated = false,
  ) => {
    const harness = host.harness()
    let by = (await harness.snapshot(Started, conversationId, ctx))?.by
    const down =
      by === undefined &&
      (await harness.snapshot(Standing, ROOT_CONVERSATION_ID, ctx))?.ultimate === conversationId
    if (down) by = conversationId
    if (by === undefined || (down && terminated)) return
    await harness.commit(async (tx) => {
      const started = await tx.doc(Started, conversationId)
      const generationObserverAlreadyCreated =
        started.yielded !== undefined && started.yielded >= generation
      if (generationObserverAlreadyCreated) return
      if (!terminated) started.yielded = generation
      const after = started.lastRoute
      started.lastRoute = await tx.createTask(
        route(host),
        {
          generation: generation as TaskId<GenerationResult>,
          inputs: terminated
            ? []
            : [...((await tx.doc(LiveDoc, conversationId)).run?.inputs ?? [])],
          by,
          ...(down ? { down } : {}),
          ...(after !== undefined ? { after } : {}),
        },
        {
          ownership: { kind: 'conversation' },
          conversationId,
          background: true,
        },
      )
    }, ctx)
  }
  const terminateRun = async (conversationId: ConversationId, ctx: Context) => {
    const run = (await host.harness().snapshot(LiveDoc, conversationId, ctx))?.run
    if (run) await observeRun(conversationId, run.taskId, ctx, true)
    return { terminate: true as const }
  }
  const EndRun = defineTask<null, { phase: 'end' }, { terminate: true }>({
    name: 'board.asked-ends-run',
    version: 1,
    initial: () => ({ phase: 'end' }),
    phases: {
      end: (_task, runtime, ctx) =>
        runtime.commit(
          () => ({
            status: 'terminal',
            outcome: { status: 'completed', result: { terminate: true } },
          }),
          ctx,
        ),
    },
    abort: (_task, runtime, ctx) =>
      runtime.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), ctx),
  })
  return defineExtension({
    name: 'messages',
    tasks: [delivery(host), route(host), settle(host), tellTask(host), EndRun],
    hooks: [
      requestNudge(host),
      hook(ToolTask, {
        beforeTool: async (call) =>
          call.name === 'ask' && call.parent
            ? { block: 'ask ends your run, so call it directly, not from a script.' }
            : undefined,
      }),
      hook(GenerationTask, {
        // Pi upstream: @earendil-works/pi-durable@1.7.0 — patched transactional beforeInput hook.
        beforeInput: (_input, api) => openQuestionsNote(api.tx, api.conversationId, Date.now()),
        afterTools: async (assistant, _results, api, ctx) => {
          const asked = await host.harness().commit(async (tx) => {
            const model = (await tx.entry(assistant))?.model?.[0]
            const calls =
              model?.role === 'assistant'
                ? model.content.flatMap((part) => (part.type === 'toolCall' ? [part.id] : []))
                : []
            const card = (await tx.doc(Messages, ROOT_CONVERSATION_ID)).messages.find(
              (message) =>
                message.from === api.conversationId &&
                message.to === 'user' &&
                message.reply &&
                message.questions?.length &&
                message.call !== undefined &&
                calls.some((id) => message.call === id || message.call!.startsWith(`${id}/`)),
            )
            if (!card) return false
            ;(await tx.doc(AskAnswers, api.conversationId)).answers[assistant] = card.text
            return true
          }, ctx)
          if (!asked) return undefined
          await observeRun(api.conversationId, api.taskId, ctx)
          return { tasks: [hookTask(EndRun, null)] }
        },
        onYield: async (final, api, ctx) => {
          await observeRun(api.conversationId, api.taskId, ctx)
          if ((await parentOf(host, api.conversationId, ctx)) !== undefined) return undefined
          const conversation = await host.harness().conversation(api.conversationId, ctx)
          if (!(await conversation?.agent(ctx))?.tools.some((tool) => tool.name === 'message'))
            return undefined
          const run = (await api.snapshot(LiveDoc, api.conversationId, ctx))?.run
          if (!run?.inputs.length) return undefined
          if ((await api.snapshot(Nudged, api.conversationId, ctx))?.run === run.inputs[0])
            return undefined
          for (const id of run.inputs) {
            const input = await (await host.harness().submission(id, ctx))?.status(ctx)
            if (input?.type !== 'input' || input.status !== 'placed') return undefined
            const entry = await api.entry(input.entry, ctx)
            if (
              entry?.kind !== 'pi.user' &&
              entry?.kind !== 'voice.utterance' &&
              !(
                entry?.kind === 'board.message' &&
                (entry.data as { from?: unknown })?.from === 'user'
              )
            )
              return undefined
          }
          const text = decisionProse(
            final.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join(''),
          )
          if (!text) return undefined
          const cards = ((await api.snapshot(Messages, ROOT_CONVERSATION_ID, ctx))?.messages ?? [])
            .filter(
              (m) =>
                m.from === api.conversationId &&
                m.to === 'user' &&
                m.reply &&
                m.state === 'delivered' &&
                m.questions?.length,
            )
            .map((m) => JSON.stringify(m.questions))
          const verdict = await judge(
            host,
            (service, signal) => service.asks(text, signal, cards),
            ctx.abortSignal ?? new AbortController().signal,
          )
          if (!('p' in verdict) || verdict.p < 0.8) return undefined
          const correction = await claimNudge(host, api.conversationId, api.taskId, ctx)
          return correction ? { kind: 'continue' as const, continue: correction } : undefined
        },
      }),
    ],
    sections: [
      section('requests', (input) =>
        input.agent.tools.some((tool) => tool.name === 'request')
          ? "Agent requests carry local ids. Use request {id, action: 'reply', text} to answer exactly one, or action: 'work' to select it for delegated work and acknowledge continuing work. Multiple eligible requests require selection before delegation. Final prose and one-way notes never answer or reassign requests. A single corrective nudge may remind you at final yield; ignored requests remain open."
          : undefined,
      ),
      section('messages', async (input, ctx) => {
        if (!input.agent.tools.some((tool) => tool.name === 'message')) return undefined
        const parent = await parentOf(host, input.conversationId, ctx)
        if (parent !== undefined)
          return `Use message only to update #${parent}, the conversation that started you, while you work; the subagent report reaches it independently. Explicit agent request ids still require request with action: 'reply'. One-way updates (reply: false) reach #${parent} as notes it reads with its next input; ask with reply: true when you need its answer to continue.`
        const agents = await host.need(SubagentsApi).residents(ctx)
        const starter = await starterOf(host, input.conversationId, ctx)
        const upward =
          starter === undefined
            ? ''
            : ` #${starter} started you: when you stop with nothing under way (no subagent, landing or reply pending), your final answer goes to it and wakes it; while work is under way, or when it is only back-and-forth with the user in your conversation (not a decision, result, blocker or request for #${starter}), it arrives as a note, and so do your one-way messages to it.`
        return `Use message to contact #id or @name. Any conversation except a subagent may message user. Messages wake their recipient; its answer returns as a reply and wakes you. End your turn instead of waiting. A one-way message (reply: false) gets no answer; use reply: true when you need one. Inputs identify their sender and local request id. Complete agent requests with request {id, action: 'reply', text}, never final prose or message. Use action: 'work' to select a request before delegation when several are eligible. One-way notes neither answer nor reassign requests; attach images with a separate one-way message.${upward}\n${agents.map((a) => `@${a.name} — ${a.description}`).join('\n')}`
      }),

      section('projects', async (input, ctx) => {
        const standing = await host.harness().snapshot(Standing, ROOT_CONVERSATION_ID, ctx)
        if (standing?.ultimate === input.conversationId) return projectsSection(host)
        if (!input.agent.tools.some((tool) => tool.name === 'message')) return undefined
        if ((await parentOf(host, input.conversationId, ctx)) !== undefined) return undefined
        return 'To reach another project, ask @ultimate to relay.'
      }),
    ],
    tools: (() => {
      const messageTool = defineTool({
        name: 'message',
        description:
          'Send a message to #id or @name; it does not wait for the recipient to answer. A busy recipient gets it after its current run, or during it with steer: true (the default for @ultimate). images forwards screenshots or other images from your conversation, to an agent or to the user. To the user without questions it is a report, one-way unless a quick check finds it clearly asks something. A worker or subagent messages only its parent (the conversation that started it). Agent requests require request {id, action: "reply", text}; message and final prose never complete them. To the user whose message you owe an answer, it is that answer (with its images and questions) and ends your run, unless an agent still waits for your answer or a branch whose reply or report you read in this run does. A typed user-question card ends the run after its whole tool round finishes, including nested scripts and neighbouring calls, even with outstanding agent requests; those requests stay open. Other messages sent from codemode or beside other calls in their tool round never end the run.',
        parameters: obj({
          to: str(),
          text: str({ minLength: 1 }),
          reply: opt(bool()),
          steer: opt(bool()),
          images: opt(imagesParameter),
          questions: opt(questionsParameter),
        }),
        ...safeToRerun(
          'The task-scoped receipt deduplicates admission; the memo returns the same id on replay.',
        ),
        async execute(input, api, ctx) {
          const informs = async () => {
            if (input.to !== 'user' || input.questions || input.reply === false) return false
            const remembered = await api.memo<number>('asks', ctx)
            if (remembered !== undefined) return remembered < 0.5
            const askedBeforeACrash = await api.memo<true>('asking', ctx)
            if (askedBeforeACrash) return true
            await api.memo('asking', true, ctx)
            const verdict = await judge(
              host,
              (service, signal) => service.asks(decisionProse(input.text), signal),
              ctx.abortSignal ?? new AbortController().signal,
            )
            return (await api.memo('asks', 'p' in verdict ? verdict.p : 0, ctx)) < 0.5
          }
          const id =
            (await api.memo<number>('message-id', ctx)) ??
            (await api.memo(
              'message-id',
              await send(
                host,
                api.conversationId,
                {
                  ...input,
                  images:
                    typeof input.images === 'number' ? parseEntryId(input.images) : input.images,
                },
                ctx,
                {
                  taskId: api.taskId,
                  callId: api.callId,
                  informs,
                },
              ),
              ctx,
            ))
          const sent = (await host
            .harness()
            .snapshot(Messages, ROOT_CONVERSATION_ID, ctx))!.messages.find(
            (message) => message.id === id,
          )

          if (sent?.re !== undefined && sent.to !== 'user')
            return {
              output: [
                {
                  type: 'text',
                  text: `Sent as your answer to message ${sent.re}.`,
                },
              ],
              control: await terminateRun(api.conversationId, ctx),
            }
          if (input.to !== 'user')
            return { output: [{ type: 'text', text: `Message ${id} sent.` }] }

          let asks = await api.memo<number>('asks', ctx)
          if (!input.questions && asks === undefined && input.reply === false) {
            const verdict = await judge(
              host,
              (service, signal) => service.asks(decisionProse(input.text), signal),
              ctx.abortSignal ?? new AbortController().signal,
            )
            asks = await api.memo('asks', 'p' in verdict ? verdict.p : 0, ctx)
          }
          const correction =
            !input.questions && asks !== undefined && asks >= 0.8
              ? await claimNudge(host, api.conversationId, api.taskId, ctx)
              : undefined
          if (correction)
            return { output: [{ type: 'text', text: `Message ${id} sent.\n\n${correction}` }] }

          const inputs =
            (await host.harness().snapshot(LiveDoc, api.conversationId, ctx))?.run?.inputs ?? []
          const read = (
            await Promise.all(
              inputs.map(async (s) => (await host.harness().submission(s, ctx))?.status(ctx)),
            )
          ).flatMap((s) =>
            s?.type === 'input' && s.entry !== undefined
              ? [{ entry: s.entry, submission: s.id }]
              : [],
          )
          const hasPendingReplies = await host
            .harness()
            .commit(
              async (tx) =>
                (await tx.doc(Messages, ROOT_CONVERSATION_ID)).messages.some(
                  (m) => m.to === api.conversationId && isOwed(m),
                ) ||
                (({ branches, askers }) => branches.length + askers.length > 0)(
                  await reported(host, tx, api.conversationId, read),
                ),
              ctx,
            )
          return {
            output: [{ type: 'text', text: `Message ${id} sent.` }],
            ...(hasPendingReplies ? {} : { control: await terminateRun(api.conversationId, ctx) }),
          }
        },
      })
      return [
        requestTool(host),
        branchTool(host),
        messageTool,
        defineTool({
          name: 'ask',
          description:
            'Ask the user a decision or approval with an answer card. text explains, questions decide. Their answer arrives as your next input. This never completes an explicit agent request.',
          parameters: obj({
            text: str({ minLength: 1 }),
            questions: questionsParameter,
            images: opt(imagesParameter),
          }),
          ...safeToRerun(
            'The shared message admission receipt deduplicates the same user-question record on replay.',
          ),
          execute: (input, api, ctx) => messageTool.execute({ ...input, to: 'user' }, api, ctx),
        }),
      ]
    })(),
  })
}
