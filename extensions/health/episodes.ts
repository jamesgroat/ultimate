import type { ProviderReport } from './api.ts'
import type { Outages } from './refs.ts'
import { failureKind } from './store.ts'

export function reportFailure(provider: string, error: string): ProviderReport {
  const kind = failureKind(error)
  const failure =
    kind === 'auth' || kind === 'billing'
      ? kind
      : /usage_limit_reached|usage_not_included|insufficient_quota|quota exceeded|usage limit|extra usage/i.test(
            error,
          )
        ? 'usage'
        : /\bcredits?\b|insufficient[ _]funds|payment required/i.test(error)
          ? 'billing'
          : 'other'
  return { provider, ok: false, failure }
}

export function updateOutage(file: Outages, report: ProviderReport, at: number) {
  if (report.ok) {
    delete file.providers[report.provider]
    return
  }
  if (report.failure === 'other') return
  const previous = file.providers[report.provider]
  file.providers[report.provider] = {
    provider: report.provider,
    since: previous?.since ?? at,
    updated: at,
    failure: report.failure,
    ...(report.resetsAt === undefined ? {} : { resetsAt: report.resetsAt }),
  }
}
