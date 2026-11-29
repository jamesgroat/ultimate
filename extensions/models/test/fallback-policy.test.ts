import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import type { Tx } from '@earendil-works/pi-durable'
import { expect, it } from 'vitest'
import type { ExtensionHost } from '../../../server/extensions.ts'
import { temp } from '../../../test/helpers.ts'
import { BeforeInput, Pin } from '../api.ts'
import { fallback, loginChecks } from '../fallback.ts'

it('applies input policy to same-id, pin and default login replacements', async () => {
  const home = await temp()
  const from = { provider: 'missing', modelId: 'same' }
  const available = [
    { provider: 'same-provider', id: 'same' },
    { provider: 'pin-provider', id: 'pinned' },
    { provider: 'default-provider', id: 'default' },
  ]
  const checked: string[] = []
  const agent = { model: from }
  const host = {
    userHome: home,
    projectRoot: home,
    settings: { getDefaultProvider: () => 'default-provider', getDefaultModel: () => 'default' },
    modelRuntime: {
      getAvailableSnapshot: () => available,
      getProvider: () => ({ auth: {} }),
      checkAuth: async () => false,
    },
    want: (api: { name: string }) => {
      if (api.name === Pin.name)
        return { pin: async () => ({ provider: 'pin-provider', modelId: 'pinned' }) }
      if (api.name === BeforeInput.name)
        return {
          allowsFallback: (model: { provider: string }) => {
            checked.push(model.provider)
            return false
          },
        }
      return undefined
    },
  } as unknown as ExtensionHost
  const tx = {
    doc: async () => agent,
    scanEntries: async () => ({ items: [] }),
  } as unknown as Tx
  const result = await fallback(host, tx, ROOT_CONVERSATION_ID, loginChecks())
  expect(checked).toEqual(['same-provider', 'pin-provider', 'default-provider'])
  expect(agent.model).toEqual(from)
  expect(result?.entries[0].data).toEqual({ from: 'missing/same', reason: 'none' })
})
