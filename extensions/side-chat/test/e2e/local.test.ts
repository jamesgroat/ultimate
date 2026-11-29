import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { exec } from '../../../../lib/exec.ts'
import type { ExtensionHost } from '../../../../server/extensions.ts'
import { temp } from '../../../../test/helpers.ts'
import { localTranscript } from '../../local.ts'

afterEach(() => vi.unstubAllGlobals())

it('converts a real WebM recording to mono 16 kHz PCM16 for local Parakeet only', async () => {
  const userHome = await temp()
  const input = join(userHome, 'recording.webm')
  await exec('ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=48000:duration=0.25',
    '-ac',
    '2',
    '-c:a',
    'libopus',
    input,
  ])
  const fetch = vi.fn<typeof globalThis.fetch>(() => {
    throw new Error('Local transcription must not call OpenAI or any network API')
  })
  vi.stubGlobal('fetch', fetch)
  const signal = new AbortController().signal
  const invoke = vi
    .fn<ExtensionHost['invoke']>()
    .mockImplementation(async (extension, action, args) => {
      expect(extension).toBe('speak')
      if (action === 'sttStatus') return { ready: true }
      expect(action).toBe('transcribe')
      const { pcm, turn } = args as { pcm: string; turn: boolean }
      expect(turn).toBe(false)
      const bytes = Buffer.from(pcm, 'base64')
      expect(bytes.length).toBe(16000 * 0.25 * 2)
      const samples = Array.from({ length: bytes.length / 2 }, (_, i) => bytes.readInt16LE(i * 2))
      expect(Math.max(...samples)).toBeGreaterThan(1000)
      expect(Math.min(...samples)).toBeLessThan(-1000)
      const crossings = samples.filter((sample, i) => i > 0 && sample > 0 && samples[i - 1] <= 0)
      expect(crossings.length).toBeGreaterThanOrEqual(109)
      expect(crossings.length).toBeLessThanOrEqual(111)
      return { text: ' local recording transcript ' }
    })
  const host = {
    userHome,
    extensions: () => [{ name: 'speak', enabled: true }],
    invoke,
  } as unknown as ExtensionHost
  expect(
    await localTranscript(
      host,
      {
        data: (await readFile(input)).toString('base64'),
        mimeType: 'audio/webm;codecs=opus',
      },
      signal,
    ),
  ).toBe('local recording transcript')
  expect(invoke.mock.calls.map(([, action]) => action)).toEqual(['sttStatus', 'transcribe'])
  expect(fetch).not.toHaveBeenCalled()
})
