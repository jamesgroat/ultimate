import { createMemo } from 'solid-js'
import { defineWebExtension, provide, ROOT, useDocOf } from '@/sdk/solid'
import { InboxFreshness, InboxItems } from '../inbox/ui.solid.tsx'
import type { InboxItem } from '../inbox/ui.solid.tsx'
import { OutagesDoc } from './refs.ts'
import type { Outage } from './refs.ts'

const headlines = {
  billing: 'out of credits',
  usage: 'usage limit reached',
  auth: 'login rejected',
}
const remedies = {
  billing: 'Add credits or review the provider billing settings.',
  usage: 'Wait for the usage limit to reset or choose another provider.',
  auth: 'Log in again: ⌘K → Log in to a provider, or replace the provider key in Secrets.',
}

function OutagePane(props: { outage: Outage }) {
  return (
    <div class="space-y-3 text-[14px] leading-6">
      <p>{remedies[props.outage.failure]}</p>
      <p class="text-muted-foreground">
        {props.outage.resetsAt
          ? `Resets ${new Date(props.outage.resetsAt).toLocaleString()}. `
          : ''}
        This episode stays in Inbox until a call to this provider succeeds. Repeated failures update
        it, not create more notices.
      </p>
    </div>
  )
}

function useOutages() {
  const doc = useDocOf(() => ROOT, OutagesDoc)
  return createMemo<InboxItem[]>(() =>
    Object.values(doc()?.providers ?? {}).map((outage) => ({
      key: `health:${outage.provider}:${outage.since}`,
      at: outage.since,
      tag: 'Provider',
      title: `${outage.provider}: ${headlines[outage.failure]}`,
      pane: <OutagePane outage={outage} />,
    })),
  )
}

export default defineWebExtension({
  provides: [
    provide(InboxItems, useOutages),
    provide(InboxFreshness, () => {
      const doc = useDocOf(() => ROOT, OutagesDoc)
      return () =>
        doc()
          ? { state: 'complete' as const }
          : { state: 'loading' as const, text: 'Provider outages are loading.' }
    }),
  ],
})
