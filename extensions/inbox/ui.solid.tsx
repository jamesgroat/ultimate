/** Inbox for Solid: the open questions and waiting items. */
import { createMemo } from 'solid-js'
import { useAllProvidedStatus, ROOT, useDocOf } from '@/sdk/solid'
import { MessagesDoc } from '../messages/refs.ts'
import { emptyMessages } from '../messages/ui.solid.tsx'
import { inboxItems, inboxStatus } from './items.web.ts'
import { InboxItems, InboxFreshness } from './points.web.ts'

/**
 * Everything that waits on the user, oldest first: open questions and other extensions' items. `failures` holds the
 * inline error card of each provider that throws; `loaded` turns true once the open questions have arrived.
 */
export function Waiting() {
  const log = useDocOf(() => ROOT, MessagesDoc)
  const failures = (<span class="contents" />) as HTMLElement
  const provided = useAllProvidedStatus(InboxItems, () => null, failures)
  const statuses = useAllProvidedStatus(InboxFreshness, () => null, failures)
  const messages = () => (log() ?? emptyMessages).messages
  const entries = createMemo(() => inboxItems(messages(), provided.values()))
  const loaded = () => log() !== undefined
  const status = createMemo(() =>
    inboxStatus(loaded(), [
      ...statuses.values(),
      ...(provided.failed() || statuses.failed()
        ? [{ state: 'error' as const, text: 'An Inbox source failed; waiting count unknown.' }]
        : []),
    ]),
  )
  return { entries, messages, failures, loaded, status }
}
/** Provider freshness; incomplete sources may have missing waiting items. */
export { InboxFreshness, InboxSourceChip } from './points.web.ts'
export type { InboxStatus } from './points.web.ts'
export { inboxCount } from './items.web.ts'
/** Every provider's waiting items, merged in the Inbox and its counters in waiting order. */
export { InboxItems } from './points.web.ts'
/** A pane to show instead of the focused question, or undefined to keep the Inbox's own pane. */
export { QuestionPane } from './points.web.ts'
/**
 * A waiting item, whose unique key selects it from `?inbox=<key>` or `inbox:open { key }`; `at` is when it started
 * waiting, in epoch milliseconds, and orders the list oldest first.
 */
export type { InboxItem } from './points.web.ts'
