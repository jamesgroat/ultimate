/** Notices: toasts under the header, plus a durable Inbox service when a replacing extension provides it. */
import { defineApi } from '../../shared/extension-api.ts'

export const tier = 'core'

/** A one-way Inbox notice; an existing key never posts again, even after Done. */
export type NoticePost = {
  key: string
  title: string
  text: string
  tag?: string
  /** Replace the notice still waiting in this slot. */
  slot?: string
}

/** Optional durable notice service. The built-in toast extension does not implement it. */
export type NoticesService = {
  /** Post once per key, replacing the waiting slot when given; return its durable Inbox ID. */
  post(notice: NoticePost): Promise<{ id: number; duplicate: boolean; coalesced?: boolean }>
}
/** Use `want`: project extensions may provide durable Inbox notices. */
export const NoticesApi = defineApi<NoticesService>()('notices')
