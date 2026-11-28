import { afterEach, expect, it, vi } from 'vitest'
import { openExternal } from '../../web/src/sdk/open-external.ts'
import { api } from '../../web/src/sdk/client.ts'

vi.mock('../../web/src/sdk/client.ts', () => ({
  api: { openExternal: vi.fn<(url: string) => Promise<unknown>>() },
}))
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

function page(hostname: string, standalone: boolean) {
  const open = vi.fn<typeof window.open>()
  vi.stubGlobal('location', { hostname })
  vi.stubGlobal('window', { open, matchMedia: () => ({ matches: standalone }) })
  return open
}

it('hands local app-window links to the host browser', async () => {
  const open = page('ultimate.localhost', true)
  await openExternal('https://example.com/')
  expect(api.openExternal).toHaveBeenCalledWith('https://example.com/')
  expect(open).not.toHaveBeenCalled()
})

it('keeps remote PWAs and normal tabs on their own device', async () => {
  for (const [hostname, standalone] of [
    ['remote.example', true],
    ['127.0.0.1', false],
  ] as const) {
    const open = page(hostname, standalone)
    await openExternal('https://example.com/')
    expect(open).toHaveBeenCalledWith('https://example.com/', '_blank', 'noreferrer')
  }
  expect(api.openExternal).not.toHaveBeenCalled()
})

it('falls back to a tab when the host opener fails', async () => {
  const open = page('127.0.0.1', true)
  vi.mocked(api.openExternal).mockRejectedValueOnce(new Error('unavailable'))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  await openExternal('https://example.com/')
  expect(open).toHaveBeenCalledWith('https://example.com/', '_blank', 'noreferrer')
})
