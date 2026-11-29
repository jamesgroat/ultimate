import { createEffect, createMemo, createRoot, createSignal, untrack } from 'solid-js'
import { api, errorMessage, ROOT, useUiState } from '@/sdk/solid'
import { animationFrames } from '../../lib/timers.shared.ts'
import { cell } from '../../lib/cell.web.ts'
import { overshadowed } from '../../lib/errors.shared.ts'
import { SpeakAction } from './refs.ts'
import type { OpenAiVoice } from './refs.ts'
import { createPlayer, fetchedVoice, systemVoice, systemVoices } from './speech.web.ts'
import type { Sentence } from './speech.web.ts'
import { VOICES } from './voices.shared.ts'

export const BLOCKED = 'Tap ▶ to let this page play sound'

export const speech = createRoot(() => {
  const [storedSelection, setVoice] = useUiState<'system' | 'openai' | 'local' | null>(
    'ext.read-aloud.voice',
    null,
  )
  const [storedVoice, setOpenaiVoice] = useUiState('ext.read-aloud.openai-voice', 'cedar')
  const openaiVoice = (): OpenAiVoice => {
    const stored = storedVoice()
    return VOICES.find((known) => known === stored) ?? 'cedar'
  }
  const [rate, setRate] = useUiState('ext.read-aloud.rate', 1.1)
  const [keyed, setKeyed] = createSignal<boolean | undefined>()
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
  const openaiOn = () => voice() === 'openai'
  const fetched = (source: 'local' | 'openai') =>
    fetchedVoice({
      load: async (text, signal) => {
        const { audio, mimeType } = await api.action(
          SpeakAction,
          { voice: source === 'local' ? 'local' : openaiVoice(), text },
          { conversationId: ROOT, signal },
        )
        return `data:${mimeType ?? 'audio/wav'};base64,${audio}`
      },
      audio: new Audio(),
      waiting: setLoadingVoice,
      failed: (error) => {
        if (source === 'local') player.pause()
        else player.stop()
        failure.set({
          key: player.state.get().key,
          message: `${source === 'local' ? 'Local voice unavailable' : 'OpenAI voice'}: ${errorMessage(error)}`,
        })
      },
    })
  const openai = fetched('openai')
  const localVoice = fetched('local')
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
    engine: () => untrack(() => (localOn() ? localVoice : openaiOn() ? openai : system)),
  })
  const source = createMemo(() =>
    voice() === null ? null : localOn() ? 'local' : openaiOn() ? 'openai' : 'system',
  )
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
        else if (openaiOn()) openai.unlock?.()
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
    voice,
    setVoice,
    openaiVoice,
    setOpenaiVoice,
    rate,
    setRate,
    keyed,
    setKeyed,
    voiced,
    openaiOn,
    warm() {
      if (!openaiOn() && !localOn()) return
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
