import { access, readFile, writeFile } from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { exec } from '../../../lib/exec.ts'
import type { ExtensionHost } from '../../../server/extensions.ts'
import { localTranscript, localTranscriptionStatus } from '../local.ts'

vi.mock('../../../lib/exec.ts', () => ({ exec: vi.fn<typeof exec>() }))
afterEach(() => vi.restoreAllMocks())

const clip = { data: Buffer.from('clip').toString('base64'), mimeType: 'audio/mp4' }
const signal = new AbortController().signal
const fixture = () => {
  const invoke = vi
    .fn<ExtensionHost['invoke']>()
    .mockImplementation(async (_extension, action) =>
      action === 'sttStatus' ? { ready: true } : { text: ' local words ' },
    )
  const host = {
    extensions: () => [{ name: 'speak', enabled: true }],
    invoke,
  } as unknown as ExtensionHost
  return { host, invoke }
}

it('converts recordings to Parakeet PCM16 without Smart Turn and cleans up', async () => {
  let output = ''
  vi.mocked(exec).mockImplementation(async (command, args) => {
    expect(command).toBe('ffmpeg')
    expect(args).toEqual([
      '-nostdin',
      '-v',
      'error',
      '-i',
      expect.any(String),
      '-vn',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-f',
      's16le',
      expect.any(String),
    ])
    expect(await readFile(args![4])).toEqual(Buffer.from('clip'))
    output = args!.at(-1)!
    await writeFile(output, Buffer.from([1, 0, 2, 0]))
    return { stdout: '', stderr: '' }
  })
  const { host, invoke } = fixture()
  expect(await localTranscript(host, clip, signal)).toBe('local words')
  expect(invoke).toHaveBeenLastCalledWith(
    'speak',
    'transcribe',
    { pcm: 'AQACAA==', turn: false },
    signal,
  )
  await expect(access(output)).rejects.toThrow('ENOENT')
  invoke.mockImplementation(async (_extension, action) => {
    if (action === 'sttStatus') return { ready: true }
    throw new Error('worker unavailable')
  })
  await expect(localTranscript(host, clip, signal)).rejects.toThrow('worker unavailable')
  await expect(access(output)).rejects.toThrow('ENOENT')
  expect(invoke.mock.calls.every(([extension]) => extension === 'speak')).toBe(true)
})

it('reports missing or broken local engines rather than using a paid fallback', async () => {
  const { host, invoke } = fixture()
  vi.spyOn(host, 'extensions').mockReturnValue([])
  expect(await localTranscriptionStatus(host, signal)).toMatchObject({ ready: false })
  await expect(localTranscript(host, clip, signal)).rejects.toThrow('Local Parakeet unavailable')
  expect(invoke).not.toHaveBeenCalled()
  vi.spyOn(host, 'extensions').mockReturnValue([{ name: 'speak', enabled: true }] as ReturnType<
    ExtensionHost['extensions']
  >)
  invoke.mockRejectedValue(new Error('missing Python'))
  expect(await localTranscriptionStatus(host, signal)).toEqual({
    ready: false,
    hint: 'Error: missing Python',
  })
  await expect(localTranscript(host, clip, signal)).rejects.toThrow('missing Python')
  expect(invoke.mock.calls.every(([, action]) => action === 'sttStatus')).toBe(true)
})
