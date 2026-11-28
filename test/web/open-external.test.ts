import { afterEach, expect, it, vi } from 'vitest'
import { openExternal } from '../../web/src/sdk/open-external.ts'
import { api, store } from '../../web/src/sdk/client.ts'

vi.mock('../../web/src/sdk/client.ts', () => ({
  api: { openExternal: vi.fn<(url: string) => Promise<unknown>>() },
  store: { getState: vi.fn<() => { localDesktop: boolean }>(() => ({ localDesktop: false })) },
}))
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

function page(localDesktop: boolean, standalone: boolean) {
  vi.mocked(store.getState).mockReturnValue({ localDesktop } as ReturnType<typeof store.getState>)
  const open = vi.fn<typeof window.open>()
  vi.stubGlobal('window', { open, matchMedia: () => ({ matches: standalone }) })
  return open
}

it('hands local app-window links to the host browser', async () => {
  const open = page(true, true)
  await openExternal('https://example.com/')
  expect(api.openExternal).toHaveBeenCalledWith('https://example.com/')
  expect(open).not.toHaveBeenCalled()
})

it('keeps remote PWAs and normal tabs on their own device', async () => {
  for (const [localDesktop, standalone] of [
    [false, true],
    [true, false],
  ] as const) {
    const open = page(localDesktop, standalone)
    await openExternal('https://example.com/')
    expect(open).toHaveBeenCalledWith('https://example.com/', '_blank', 'noreferrer')
  }
  expect(api.openExternal).not.toHaveBeenCalled()
})

it('falls back to a tab when the host opener fails', async () => {
  const open = page(true, true)
  vi.mocked(api.openExternal).mockRejectedValueOnce(new Error('unavailable'))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  await openExternal('https://example.com/')
  expect(open).toHaveBeenCalledWith('https://example.com/', '_blank', 'noreferrer')
})
