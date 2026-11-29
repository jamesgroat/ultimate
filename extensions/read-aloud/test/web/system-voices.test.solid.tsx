import { flush } from 'solid-js'
import { beforeEach, expect, it, vi } from 'vitest'

const harness = vi.hoisted(() => ({
  spoken: [] as string[],
  said: [] as string[],
  sources: [] as string[],
  requests: [] as { name: string; text?: string; voice?: string }[],
  played: [] as { audio: number; src: string }[],
  audioInstances: 0,
  fail: false,
  selection: null as 'system' | 'local' | 'openai' | null,
}))
vi.mock('@/sdk/solid', async () => {
  const { createSignal } = await import('solid-js')
  return {
    api: {
      action: (ref: { name: string }, args: { text?: string; voice?: string }) => {
        harness.requests.push({ name: ref.name, ...args })
        if (ref.name === 'speak' && args.text) {
          harness.spoken.push(args.text)
          harness.sources.push(args.voice!)
          if (harness.fail) return Promise.reject(new Error('Cold worker failed'))
        }
        return new Promise(() => undefined)
      },
    },
    errorMessage: String,
    ROOT: 1,
    useConversation: () => () => ({ entries: [], live: {}, busy: false }),
    useUiState: (key: string, initial: unknown) =>
      createSignal<unknown>(
        key === 'ext.read-aloud.voice' ? (harness.selection ?? initial) : initial,
      ),
  }
})

class FakeSynth extends EventTarget {
  voices: unknown[] = []
  getVoices = () => this.voices
  cancel() {}
  speak(utterance: { text: string }) {
    harness.said.push(utterance.text)
  }
}

beforeEach(({ onTestFinished }) => {
  const warnings = vi.spyOn(console, 'warn')
  onTestFinished(() => warnings.mockRestore())
  const listeners = vi.spyOn(globalThis, 'addEventListener')
  onTestFinished(() => {
    for (const [type, listener, options] of listeners.mock.calls)
      removeEventListener(type, listener, options)
    listeners.mockRestore()
  })
  vi.resetModules()
  vi.stubGlobal(
    'Audio',
    class extends EventTarget {
      id = harness.audioInstances++
      src = ''
      playbackRate = 1
      duration = 1
      play = () => {
        harness.played.push({ audio: this.id, src: this.src })
        return Promise.resolve()
      }
      pause() {}
    },
  )
  harness.spoken.length = 0
  harness.said.length = 0
  harness.sources.length = 0
  harness.requests.length = 0
  harness.played.length = 0
  harness.audioInstances = 0
  harness.fail = false
  vi.stubGlobal(
    'SpeechSynthesisUtterance',
    class {
      text: string
      constructor(text: string) {
        this.text = text
      }
      addEventListener() {}
    },
  )
})

const speakWith = async (
  synth: FakeSynth,
  selection: 'system' | 'local' | 'openai' | null = 'system',
  capability: { keyed: boolean | undefined } = { keyed: true },
) => {
  vi.stubGlobal('speechSynthesis', synth)
  harness.selection = selection
  const { speech } = await import('../../voice.solid.tsx')
  const { splitSentences } = await import('../../speech.web.ts')
  speech.setKeyed(capability.keyed)
  flush()
  const say = () => {
    speech.load('reply', [], true)
    speech.push('reply', splitSentences('Hello there.', true).sentences[0])
  }
  return { speech, say }
}

it.each([true, false])(
  'an unset selection holds its queued answer until Kokoro configuration is known (%s)',
  async (configured) => {
    const synth = new FakeSynth()
    synth.voices = [{ name: 'Device voice' }]
    const { speech, say } = await speakWith(synth, null)
    say()
    for (const type of ['pointerdown', 'pointerup', 'keydown']) dispatchEvent(new Event(type))
    expect(harness.played).toEqual(
      Array.from({ length: 3 }, () => ({
        audio: 1,
        src: 'data:audio/wav;base64,UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA==',
      })),
    )
    await Promise.resolve()
    expect(harness.sources).toEqual([])
    expect(harness.requests).toEqual([])
    expect(harness.said).toEqual([])
    expect(speech.state.get()).toMatchObject({ key: 'reply', index: 0, paused: true })
    speech.setLocal(configured)
    flush()
    await vi.waitFor(() => expect(harness.sources).toEqual(configured ? ['local'] : []))
    expect(speech.loadingVoice()).toBe(configured)
    expect(harness.said).toEqual(configured ? [] : ['Hello there.'])
    expect(speech.items()).toHaveLength(1)
    expect(console.warn).not.toHaveBeenCalled()
    speech.stop()
  },
)

it('an absent Kokoro and absent browser voices never implicitly choose paid speech', async () => {
  const { speech, say } = await speakWith(new FakeSynth(), null)
  speech.setLocal(false)
  flush()
  say()
  await Promise.resolve()
  expect(speech.voice()).toBe('system')
  expect(harness.sources).toEqual([])
  speech.stop()
})

it.each(['local', 'system', 'openai'] as const)(
  'late configuration preserves an explicit %s selection',
  async (selection) => {
    const { speech } = await speakWith(new FakeSynth(), selection)
    speech.setLocal(true)
    flush()
    expect(speech.voice()).toBe(selection)
    speech.setLocal(false)
    flush()
    expect(speech.voice()).toBe(selection)
    speech.stop()
  },
)

it('keeps Local selected while unavailable, pauses on failure and retries without other speech sources', async () => {
  const synth = new FakeSynth()
  synth.voices = [{ name: 'Device voice' }]
  const { speech, say } = await speakWith(synth)
  speech.setVoice('local')
  speech.setLocal(false)
  flush()
  harness.fail = true
  say()
  await vi.waitFor(() => expect(speech.state.get().paused).toBe(true))
  expect(speech.failure.get()?.message).toContain('Local voice unavailable')
  expect(speech.state.get().index).toBe(0)
  expect(harness.sources).toEqual(['local'])
  expect(harness.said).toEqual([])
  harness.fail = false
  speech.resume()
  await vi.waitFor(() => expect(harness.sources).toEqual(['local', 'local']))
  expect(speech.failure.get()).toBeUndefined()
  expect(speech.loadingVoice()).toBe(true)
  expect(harness.said).toEqual([])
  speech.stop()
  flush()
  expect(speech.loadingVoice()).toBe(false)
})

it.each([undefined, false, true])(
  'keeps persisted OpenAI on its fetched engine regardless of key capability (%s)',
  async (capability) => {
    const synth = new FakeSynth()
    synth.voices = [{ name: 'Device voice' }]
    const { speech, say } = await speakWith(synth, 'openai', { keyed: capability })
    speech.setLocal(true)
    flush()
    expect(speech.voice()).toBe('openai')
    expect(speech.keyed()).toBe(capability)
    say()
    await vi.waitFor(() => expect(harness.spoken).toEqual(['Hello there.']))
    expect(harness.sources).toEqual(['cedar'])
    expect(harness.said).toEqual([])
    expect(harness.played).toEqual([])
    expect(console.warn).not.toHaveBeenCalled()
    speech.stop()
  },
)

it('keeps the system voice when the browser has voices, including ones that load late', async () => {
  const synth = new FakeSynth()
  const { speech, say } = await speakWith(synth)
  synth.voices = [{ name: 'Late voice' }]
  synth.dispatchEvent(new Event('voiceschanged'))
  flush()
  expect(speech.provider()).toBeUndefined()
  say()
  expect(harness.said).toEqual(['Hello there.'])
  expect(harness.spoken).toEqual([])
})
