import {
  defineDoc,
  defineTool,
  GenerationTask,
  hook,
  LiveDoc,
  ROOT_CONVERSATION_ID,
} from '@earendil-works/pi-durable'
import { num, obj, opt, str } from '@earendil-works/pi-schema'
import type { ExtensionHost } from '../../server/extensions.ts'
import { safeToRerun } from '../../lib/replay.ts'
import { isOpen } from '../../lib/message-state.shared.ts'
import { Messages } from './api.ts'
import { requestRun, runInputs, Serving } from './addresses.ts'
import { MessageEntry } from '../entries/api.ts'
import { sendResult } from './delivery.ts'

const Receipts = defineDoc<{ calls: Record<string, number> }>({
  kind: 'board.request-receipts',
  version: 1,
  checkpointWhen: () => false,
  scope: 'task',
  initial: () => ({ calls: {} }),
})

export const requestTool = (host: ExtensionHost) =>
  defineTool({
    name: 'request',
    description:
      'Select or answer an outstanding agent request addressed to you by its local id. work selects it for delegated work and acknowledges continuing work this run; reply requires text and completes exactly that request. Final prose and one-way messages never complete requests.',
    parameters: obj({ id: num(), action: str(), text: opt(str()) }),
    ...safeToRerun(
      'The request change and call receipt commit together; replay returns the recorded id.',
    ),
    async execute(input, api, ctx) {
      if (input.action !== 'work' && input.action !== 'reply')
        throw new Error('action must be work or reply')
      const id = await host.harness().commit(async (tx) => {
        const receipts = await tx.doc(Receipts, api.taskId)
        if (receipts.calls[api.callId] !== undefined) return receipts.calls[api.callId]
        if (!Number.isSafeInteger(input.id) || input.id < 1)
          throw new Error('id must be a local request id')
        const message = (await tx.doc(Messages, ROOT_CONVERSATION_ID)).messages.find(
          (m) => m.id === input.id,
        )
        if (
          !message ||
          message.to !== api.conversationId ||
          message.from === 'user' ||
          !isOpen(message) ||
          message.ownerSettled
        )
          throw new Error(
            `Request ${input.id} is not an outstanding agent request addressed to you`,
          )
        const state = await requestRun(tx, api.conversationId)
        if (input.action === 'work') {
          state.selected = input.id
          if (!state.acknowledged.includes(input.id)) state.acknowledged.push(input.id)
        } else {
          if (!input.text?.trim()) throw new Error('reply requires nonempty text')
          await sendResult(
            host,
            tx,
            api.conversationId,
            {
              message: message.id,
              from: message.from,
              ...(message.remote ? { remote: message.remote } : {}),
            },
            input.text,
            { reply: true, replyRun: state.run },
          )
          message.state = 'answered'
          delete (await tx.doc(Serving, ROOT_CONVERSATION_ID)).owners[message.id]
          if (state.selected === message.id) delete state.selected
        }
        receipts.calls[api.callId] = input.id
        return input.id
      }, ctx)
      return {
        output: [
          {
            type: 'text',
            text: `Request ${id}: ${input.action === 'work' ? 'continuing work' : 'answered'}.`,
          },
        ],
      }
    },
  })

export function requestNudge(host: ExtensionHost) {
  return hook(GenerationTask, {
    onYield: async (_answer, api, ctx) => {
      const ids = await host.harness().commit(async (tx) => {
        if ((await tx.doc(LiveDoc, api.conversationId)).run?.taskId !== api.taskId) return []
        const state = await requestRun(tx, api.conversationId)
        if (state.nudged) return []
        const read = new Set(
          (await runInputs(tx, api.conversationId)).flatMap((entry) =>
            MessageEntry.is(entry) ? [entry.data.id] : [],
          ),
        )
        const open = (await tx.doc(Messages, ROOT_CONVERSATION_ID)).messages.filter(
          (m) =>
            m.to === api.conversationId &&
            m.from !== 'user' &&
            isOpen(m) &&
            !m.ownerSettled &&
            read.has(m.id) &&
            !state.acknowledged.includes(m.id),
        )
        if (open.length) state.nudged = true
        return open.map((m) => m.id)
      }, ctx)
      return ids.length
        ? {
            kind: 'continue' as const,
            continue: `${ids.map((id) => `request { id: ${id}, action: 'reply', text }`).join(' or ')} to answer. Agent requests ${ids.join(', ')} remain unanswered; action: 'work' selects one and acknowledges continuing work. Final prose does not answer them. This is the only corrective nudge this run.`,
          }
        : undefined
    },
  })
}
