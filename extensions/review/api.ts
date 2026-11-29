/** Trusted repository sources for Review; providers resolve opaque ids on every operation. */
import type { ConversationId } from '@earendil-works/pi-durable'
import { defineApi } from '../../shared/extension-api.ts'
import type { ReviewRange } from './refs.ts'

export type ReviewSourcesService = {
  /** Resolve an allowed existing checkout, throwing if the source is no longer trusted. */
  resolve(source: string): Promise<{
    cwd: string
    label: string
    base?: string
    recipient?: ConversationId
    github?: string
  }>
  /** List specs for this source without replacing Review's diff implementation. */
  ranges(source: string): Promise<ReviewRange[]>
}

/** Optional trusted source provider; without a selected source Review uses conversation checkouts. */
export const ReviewSources = defineApi<ReviewSourcesService>()('review.sources')
