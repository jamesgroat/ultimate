import { defineDoc, LiveDoc } from '@earendil-works/pi-durable'
import type { ConversationId, SubmissionId, TaskId } from '@earendil-works/pi-durable'
import type { Context } from '@earendil-works/chord/context'
import type { ExtensionHost } from '../../server/extensions.ts'

export const Nudged = defineDoc<{ run?: SubmissionId; owner?: TaskId }>({
  kind: 'questions.nudged',
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'initial',
  checkpointWhen: () => false,
  initial: () => ({}),
})

export const CARD_NUDGE =
  'You asked the user for a decision without an answer card. If a response is needed, send the actual question with message { to: "user", text, questions }, using the appropriate kinds and options. Otherwise state your conclusion without asking. Do not invent or answer a decision. This is the only corrective nudge for this run.'

export function decisionProse(text: string) {
  return text
    .replace(/^\s*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^\s*\1[^\n]*(?:\n|$)|(?![\s\S]))/gm, '')
    .replace(/^(?: {4}|\t|\s*>).*$/gm, '')
    .replace(/`+[^`]*`+|"[^"]*"|“[^”]*”|‘[^’]*’|(?<!\w)'[^'\n]+'(?!\w)/g, '')
    .trim()
}

export async function claimNudge(
  host: ExtensionHost,
  conversation: ConversationId,
  owner: TaskId,
  ctx: Context,
) {
  return host.harness().commit(async (tx) => {
    const run = (await tx.doc(LiveDoc, conversation)).run
    const key = run?.inputs[0]
    if (!key) return undefined
    const receipt = await tx.doc(Nudged, conversation)
    if (receipt.run === key) return receipt.owner === owner ? CARD_NUDGE : undefined
    receipt.run = key
    receipt.owner = owner
    return CARD_NUDGE
  }, ctx)
}
