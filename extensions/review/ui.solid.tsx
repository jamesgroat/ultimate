/** Review's optional trusted repository picker and navigation contract. */
import type { JSX } from '@solidjs/web'
import { definePoint } from '@/sdk/solid'

/** Repository providers select opaque ids, never browser-supplied filesystem paths. */
export const SourcePicker = definePoint<
  { source?: string; select: (source: string | undefined) => void },
  JSX.Element
>('review.source-picker')
export type { ReviewTarget, ReviewRequest } from './link-state.web.ts'
