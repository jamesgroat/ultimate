import type { ExtensionHost } from '../../server/extensions.ts'

const KOKORO = 'mlx-community/Kokoro-82M-bf16'

async function configured(host: ExtensionHost, signal: AbortSignal) {
  if (!host.extensions().some((extension) => extension.name === 'speak' && extension.enabled))
    throw new Error('Local speech needs the speak extension')
  const prefs = (await host.invoke('speak', 'prefs', null, signal)) as {
    source?: string
    model?: string
  }
  signal.throwIfAborted()
  if (prefs.source !== 'mlx' || prefs.model !== KOKORO)
    throw new Error('Local speech needs Kokoro selected in Speak voice settings')
  return prefs
}

export async function localSpeechReady(host: ExtensionHost, signal: AbortSignal) {
  if (!host.extensions().some((extension) => extension.name === 'speak' && extension.enabled))
    return false
  const prefs = (await host.invoke('speak', 'prefs', null, signal)) as {
    source?: string
    model?: string
  }
  return prefs.source === 'mlx' && prefs.model === KOKORO
}

export async function warmLocalSpeech(host: ExtensionHost, signal: AbortSignal) {
  await configured(host, signal)
  await host.invoke('speak', 'mlxWarm', { model: KOKORO }, signal)
  signal.throwIfAborted()
}

export async function localSpeech(host: ExtensionHost, text: string, signal: AbortSignal) {
  await configured(host, signal)
  const result = (await host.invoke('speak', 'render', { text, engine: 'mlx' }, signal)) as {
    audio?: string
    mimeType?: string
  }
  signal.throwIfAborted()
  if (!result.audio || !result.mimeType?.startsWith('audio/'))
    throw new Error('Local speech returned no audio')
  return result
}
