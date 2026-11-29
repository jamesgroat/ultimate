import { createEffect, createMemo, createRoot, createSignal, untrack } from 'solid-js'
import { api, errorMessage, ROOT, useUiState } from '@/sdk/solid'
import { animationFrames } from '../../lib/timers.shared.ts'
import { cell } from '../../lib/cell.web.ts'
import { overshadowed } from '../../lib/errors.shared.ts'
import { SpeakAction } from './refs.ts'
import type { GeminiVoice, OpenAiVoice, ServerVoice } from './refs.ts'
import { createPlayer, fetchedVoice, systemVoice, systemVoices } from './speech.web.ts'
import type { Sentence } from './speech.web.ts'
import { GEMINI_VOICES, VOICES } from './voices.shared.ts'

const GEMINI_REQUESTS = 3

export const BLOCKED = 'Tap ▶ to let this page play sound'

export const speech = createRoot(() => {
  const [storedSelection, setVoice] = useUiState<'system' | 'openai' | 'local' | 'gemini' | null>(
    'ext.read-aloud.voice',
    null,
  )
  const [storedVoice, setOpenaiVoice] = useUiState('ext.read-aloud.openai-voice', 'cedar')
  const openaiVoice = (): OpenAiVoice => {
    const stored = storedVoice()
    return VOICES.find((known) => known === stored) ?? 'cedar'
  }
  const [storedGemini, setGeminiVoice] = useUiState('ext.read-aloud.gemini-voice', 'Charon')
  const geminiVoice = (): GeminiVoice => {
    const stored = storedGemini()
    return GEMINI_VOICES.find((known) => known === stored) ?? 'Charon'
  }
  const [rate, setRate] = useUiState('ext.read-aloud.rate', 1.1)
  const [keyed, setKeyed] = createSignal<boolean | undefined>()
  const [geminiKeyed, setGeminiKeyed] = createSignal<boolean | undefined>()
  const [local, setLocal] = createSignal<boolean | undefined>()
  const voice = createMemo(
    () => storedSelection() ?? (local() === undefined ? null : local() ? 'local' : 'system'),
  )
  const [loadingVoice, setLoadingVoice] = createSignal(false)
  const [warming, setWarming] = createSignal(false)
  const failure = cell<{ key?: string; message: string } | undefined>(undefined)
  const voices = systemVoices()
  const [voiced, setVoiced] = createSignal(voices.some())
  voices.subscribe(() => setVoiced(voices.some()))
  const localOn = () => voice() === 'local'
  const provider = (): 'openai' | 'gemini' | 'local' | undefined => {
    if (localOn()) return 'local'
    if (voice() === 'gemini') return 'gemini'
    if (voice() === 'openai') return 'openai'
    return undefined
  }
  const serverVoice = (): ServerVoice | undefined => {
    if (voice() === 'gemini' && geminiKeyed() !== false) return geminiVoice()
    if (voice() === 'openai' && keyed() !== false) return openaiVoice()
    return undefined
  }
  const fetched = (
    name: string,
    slots: number | undefined,
    voiceNow: () => ServerVoice | 'local',
  ) =>
    fetchedVoice({
      load: async (text, signal) => {
        const { audio, mimeType } = await api.action(
          SpeakAction,
          { voice: voiceNow(), text },
          { conversationId: ROOT, signal },
        )
        return `data:${mimeType ?? 'audio/wav'};base64,${audio}`
      },
      audio: new Audio(),
      slots,
      waiting: setLoadingVoice,
      failed: (error) => {
        if (name === 'Local') player.pause()
        else player.stop()
        failure.set({
          key: player.state.get().key,
          message: `${name === 'Local' ? 'Local voice unavailable' : `${name} voice`}: ${errorMessage(error)}`,
        })
      },
    })
  const openai = fetched('OpenAI', undefined, openaiVoice)
  const localVoice = fetched('Local', undefined, () => 'local')
  const gemini = fetched('Gemini', GEMINI_REQUESTS, geminiVoice)
  const system = systemVoice()
  let holding = () => false
  let awaitingSelection = false
  const player = createPlayer({
    rate: () => untrack(rate),
    enabled: () => true,
    listening: () =>
      untrack(() => {
        awaitingSelection = voice() === null
        return awaitingSelection || holding()
      }),
    frame: animationFrames,
    engine: () =>
      untrack(() => {
        const using = provider()
        return using === 'local'
          ? localVoice
          : using === 'openai'
            ? openai
            : using === 'gemini'
              ? gemini
              : system
      }),
  })
  const source = createMemo(() => (voice() === null ? null : (provider() ?? 'system')))
  createEffect(source, (selected) => {
    if (selected === null) return
    player.switched()
    if (awaitingSelection) player.resume()
  })
  for (const type of ['pointerdown', 'pointerup', 'keydown'] as const)
    addEventListener(
      type,
      () => {
        if (voice() === null || localOn()) localVoice.unlock?.()
        else if (voice() === 'openai') openai.unlock?.()
        else if (voice() === 'gemini') gemini.unlock?.()
        else system.unlock?.()
      },
      { capture: true },
    )
  return {
    ...player,
    load(
      key: string,
      sentences: readonly Sentence[],
      streaming: boolean,
      hold: () => boolean = () => false,
    ) {
      failure.set(undefined)
      holding = hold
      player.load(key, sentences, streaming)
    },
    resume() {
      if (localOn()) localVoice.unlock?.()
      failure.set(undefined)
      player.resume()
    },
    toggle() {
      failure.set(undefined)
      player.toggle()
    },
    failure,
    loadingVoice,
    warming,
    local,
    setLocal,
    localOn,
    openaiOn: () => voice() === 'openai',
    voice,
    setVoice,
    openaiVoice,
    setOpenaiVoice,
    geminiVoice,
    setGeminiVoice,
    rate,
    setRate,
    keyed,
    setKeyed,
    geminiKeyed,
    setGeminiKeyed,
    voiced,
    provider,
    serverVoice,
    warm() {
      if (provider() !== 'openai' && !localOn()) return
      if (localOn()) setWarming(true)
      void api
        .action(
          SpeakAction,
          { voice: localOn() ? 'local' : openaiVoice() },
          { conversationId: ROOT },
        )
        .catch(overshadowed)
        .finally(() => setWarming(false))
    },
  }
})

export type Speech = typeof speech
