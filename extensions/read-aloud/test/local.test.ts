import { expect, it, vi } from 'vitest'
import type { ActionContext } from '../../../server/actions.ts'
import type { ExtensionHost } from '../../../server/extensions.ts'
import { localSpeechReady } from '../local.ts'
import { actions } from '../server.ts'

it('uses configured Kokoro for local warm and rendering, without consulting OpenAI or transcription', async () => {
  const invoke = vi.fn<ExtensionHost['invoke']>().mockImplementation(async (_extension, action) => {
    if (action === 'prefs') return { source: 'mlx', model: 'mlx-community/Kokoro-82M-bf16' }
    if (action === 'render') return { audio: 'AQACAA==', mimeType: 'audio/mp4' }
    if (action === 'mlxWarm') return {}
    throw new Error(`Unexpected action ${action}`)
  })
  const host = {
    extensions: () => [{ name: 'speak', enabled: true }],
    invoke,
  } as unknown as ExtensionHost
  const signal = new AbortController().signal
  const ctx = { host, signal } as ActionContext
  expect(await localSpeechReady(host, signal)).toBe(true)
  expect(await actions.speak({ voice: 'local' }, ctx)).toEqual({})
  expect(invoke).toHaveBeenCalledWith(
    'speak',
    'mlxWarm',
    { model: 'mlx-community/Kokoro-82M-bf16' },
    signal,
  )
  expect(await actions.speak({ voice: 'local', text: 'Hello.' }, ctx)).toEqual({
    audio: 'AQACAA==',
    mimeType: 'audio/mp4',
  })
  expect(invoke).toHaveBeenLastCalledWith(
    'speak',
    'render',
    { text: 'Hello.', engine: 'mlx' },
    signal,
  )
  invoke.mockResolvedValue({ source: 'device' })
  expect(await localSpeechReady(host, signal)).toBe(false)
  await expect(actions.speak({ voice: 'local', text: 'No fallback.' }, ctx)).rejects.toThrow(
    'Kokoro selected',
  )
  invoke.mockResolvedValue({ source: 'mlx', model: 'other/model' })
  await expect(actions.speak({ voice: 'local', text: 'No other model.' }, ctx)).rejects.toThrow(
    'Kokoro selected',
  )
})
