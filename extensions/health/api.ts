/**
 * Health: whether each model provider with a login on this machine works, from its real calls, kept in
 * `~/.ultimate/health.json`.
 */
import { defineApi } from '../../shared/extension-api.ts'
import type { ProviderHealth } from './refs.ts'

/** Health adds native outage items when Inbox is enabled. */
export const wants = ['inbox']

export type { ProviderHealth }

/** A service call's outcome, without raw response text or credentials. */
export type ProviderReport =
  | { provider: string; ok: true }
  | {
      provider: string
      ok: false
      failure: 'billing' | 'usage' | 'auth' | 'other'
      resetsAt?: number
    }

export interface HealthService {
  /** Update the provider's one Inbox outage episode; a successful call closes it. */
  report(outcome: ProviderReport): Promise<void>
  /** This machine's provider health, from `~/.ultimate/health.json`; use it before relying on a provider. */
  providers(): Promise<ProviderHealth[]>
}
/** Provider health; `want` it, since health is optional. */
export const HealthApi = defineApi<HealthService>()('health')
