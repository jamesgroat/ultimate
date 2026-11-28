import { flush } from 'solid-js'
import { beforeEach, expect, it, vi } from 'vitest'

const harness = vi.hoisted(() => ({
  spoken: [] as string[],
  said: [] as string[],
  sources: [] as string[],
  fail: false,
}))
vi.mock('@/sdk/solid', async () => {
  const { createSignal } = await import('solid-js')
  return {
    api: {
      action: (ref: { name: string }, args: { text?: string; voice?: string }) => {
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
    useUiState: (_key: string, initial: unknown) => createSignal<unknown>(initial),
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

beforeEach(() => {
  vi.resetModules()
  vi.stubGlobal(
    'Audio',
    class extends EventTarget {
      src = ''
      playbackRate = 1
      duration = 1
      play = () => Promise.resolve()
      pause() {}
    },
  )
  harness.spoken.length = 0
  harness.said.length = 0
  harness.sources.length = 0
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

const speakWith = async (synth: FakeSynth) => {
  vi.stubGlobal('speechSynthesis', synth)
  const { speech } = await import('../../voice.solid.tsx')
  const { splitSentences } = await import('../../speech.web.ts')
  speech.setVoice('system')
  speech.setKeyed(true)
  flush()
  const say = () => {
    speech.load('reply', [], true)
    speech.push('reply', splitSentences('Hello there.', true).sentences[0])
  }
  return { speech, say }
}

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

it('speaks with OpenAI when the browser has no system voices and a key is set', async () => {
  const { speech, say } = await speakWith(new FakeSynth())
  expect(speech.voice()).toBe('system')
  say()
  await vi.waitFor(() => expect(harness.spoken).toEqual(['Hello there.']))
  expect(harness.said).toEqual([])
})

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
