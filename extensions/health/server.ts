import { checkpointEvery } from '../../shared/checkpoint.ts'
import type { AssistantMessage } from '@earendil-works/pi-ai'
import {
  defineExtension,
  defineDoc,
  ROOT_CONVERSATION_ID,
  GenerationTask,
  hook,
} from '@earendil-works/pi-durable'
import type { ExtensionHost } from '../../server/extensions.ts'
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context'
import { inProcess } from '../../lib/errors.shared.ts'
import { readHealth, record, reset } from './store.ts'
import type { ProviderReport } from './api.ts'
import type { Outages } from './refs.ts'
import { reportFailure, updateOutage } from './episodes.ts'
import { HealthApi } from './api.ts'
import { LoginChanged } from '../models/api.ts'
import type { Flip, HealthEntry } from './store.ts'
import { Changed, InboxCountAction } from './refs.ts'
import { implementAction } from '../../lib/actions.ts'
import { AutomationsApi } from '../automations/api.ts'

export function responseEntry(message: AssistantMessage, now: number): HealthEntry | undefined {
  if (message.stopReason === 'aborted') return undefined
  if (message.stopReason === 'error')
    return { lastFail: now, error: message.errorMessage ?? 'error', lastUsed: now }
  return { lastOk: now, lastUsed: now }
}

function openHarness(host: Pick<ExtensionHost, 'harness'>) {
  try {
    return host.harness()
  } catch {
    return undefined
  }
}

export async function announce(host: Pick<ExtensionHost, 'harness' | 'emit'>, flips: Flip[]) {
  const changed = flips.filter((flip) => flip.from !== flip.to)
  if (!changed.length) return
  const harness = openHarness(host)
  if (!harness) return
  await harness
    .commit(async (tx) => {
      for (const { provider, to, error } of changed)
        await host.emit(tx, Changed, { provider, state: to, ...(error ? { error } : {}) })
    }, context)
    .catch((error: unknown) => console.error('health: announcing a change failed:', error))
}

export async function recordHealth(
  userHome: string,
  provider: string,
  entry: HealthEntry,
  model: string | undefined,
  announceHealthFlip: (flips: Flip[]) => Promise<void>,
) {
  await announceHealthFlip([await record(userHome, provider, entry, model)])
}

export const OutagesState = defineDoc<Outages>({
  kind: 'health.outages',
  scope: 'conversation',
  version: 1,
  history: 'latest',
  fork: 'initial',
  initial: () => ({ providers: {} }),
  checkpointWhen: checkpointEvery(100),
})
export const docs = [OutagesState]
export const pollActions = ['inboxCount']

export const actions = {
  inboxCount: implementAction(
    InboxCountAction,
    async (_args, { host }) =>
      Object.keys(
        (await host.harness().snapshot(OutagesState, ROOT_CONVERSATION_ID, context))?.providers ??
          {},
      ).length,
  ),
}

export default function health(host: ExtensionHost) {
  const announceHealthFlip = (flips: Flip[]) => announce(host, flips)
  const report = async (outcome: ProviderReport, sample?: HealthEntry, model?: string) => {
    const now = Date.now()
    const errors = {
      auth: '401',
      billing: '402',
      usage: '429 usage_limit_reached',
      other: undefined,
    }
    const error = outcome.ok ? undefined : errors[outcome.failure]
    const entry =
      sample ??
      (outcome.ok
        ? { lastOk: now, lastUsed: now }
        : { lastUsed: now, ...(error ? { lastFail: now, error } : {}) })
    await recordHealth(host.userHome, outcome.provider, entry, model, announceHealthFlip)
    await host.harness().commit(async (tx) => {
      updateOutage(await tx.doc(OutagesState, ROOT_CONVERSATION_ID), outcome, now)
    }, context)
  }
  host.react('login-changed', [LoginChanged], async (tx, { data }) => {
    for (const { provider, from, to } of await reset(host.userHome, [data.provider]))
      if (from !== to) await host.emit(tx, Changed, { provider, state: to })
  })
  const automations = host.need(AutomationsApi)
  host.onOpen(async (opened) => {
    opened.defer(
      automations.trigger({
        event: Changed,
        description: 'Provider health changed',
        fields: { provider: 'Provider name', state: 'ok | failing | unknown' },
      }),
    )
  })
  host.react('automations', [Changed], (tx, event) => automations.matched(tx, event), {
    from: { cursorOf: 'automations/events' },
  })
  host.implement(HealthApi, {
    report,
    providers: async () =>
      (await readHealth(host.userHome)).filter(
        (entry) => host.modelRuntime.getProviderAuthStatus(entry.provider).configured,
      ),
  })
  return defineExtension({
    name: 'health',
    hooks: [
      hook(GenerationTask, {
        afterResponse(message) {
          const entry = responseEntry(message, Date.now())
          if (!entry) return
          const hasLocalLogin = host.modelRuntime.getProviderAuthStatus(message.provider).configured
          if (!hasLocalLogin) return
          inProcess(
            'outage observations are advisory; the next provider call updates the episode',
            report(
              message.stopReason === 'error'
                ? reportFailure(message.provider, message.errorMessage ?? 'error')
                : { provider: message.provider, ok: true },
              entry,
              message.model,
            ).catch((error: unknown) =>
              console.error('health: recording an outage failed:', error),
            ),
          )
        },
      }),
    ],
  })
}
