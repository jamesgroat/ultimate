import type { ConversationId } from '@earendil-works/pi-durable'
import type { MarkdownOrigin } from '../../web/src/components/markdown/source.ts'
import type { JSX } from '@solidjs/web'
import { definePoint } from '../../web/src/sdk/types.ts'
import type { Message } from '../messages/refs.ts'

export type InboxItem = {
  key: string
  at: number
  conversation?: ConversationId
  tag: string
  title: string
  gist?: string
  origin?: MarkdownOrigin
  pane: JSX.Element
}

export type InboxStatus = {
  state: 'complete' | 'loading' | 'partial' | 'error'
  text?: string
}

export const InboxFreshness = definePoint<null, InboxStatus>('inbox.freshness')
export const InboxSourceChip = definePoint<import('./items.web.ts').Entry, JSX.Element>(
  'inbox.sourceChip',
)
export const InboxItems = definePoint<null, InboxItem[]>('inbox.items')
export const QuestionPane = definePoint<
  { message: Message | undefined; phone: boolean; close: () => void },
  (() => JSX.Element) | undefined
>('inbox.question-pane')
