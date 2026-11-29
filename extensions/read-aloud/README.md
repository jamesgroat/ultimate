Read aloud: the page's one speech player, and a speaker on each agent message's action row that plays the whole answer,
lightly rewritten for listening.

## Local speech

Choose **Local** in Speech settings to use the optional personal `speak` extension's saved Kokoro voice and rate.
Its `prefs` must select `source: 'mlx'` and `model: 'mlx-community/Kokoro-82M-bf16'`. No other model or speech
source is substituted: missing configuration and render failures pause with **Voice unavailable · Retry**.
Retry resumes the failed sentence. Local configuration does not depend on transcription readiness or a warm worker.
The shared player warms via `mlxWarm`, renders via `render({ text, engine: 'mlx' })`, and uses the returned audio MIME.
Loading audio shows **Loading voice…**; Stop cancels pending playback and late results are ignored. A tap unlocks the
selected audio element synchronously, before any server work, for phone playback.

## How it works

- **The player** (`speech.ts`, `voice.solid.tsx`) is one per page and keyed by source: `load(key, …)` stops whatever
  plays (loading the same key again only replaces its queue, so a seek keeps its `idle()` waiters), and sentences pushed for another key are ignored. It plays sentence by sentence, also while a reply still
  streams, keeps a word clock, learns how fast each speed really speaks, waits until idle, steps by sentence or
  paragraph. A source can pass a hold (Side chat holds playback while it records): a sentence that would start then waits,
  paused, for that source to resume it. Side chat and the speaker both play through it;
  `ui.solid.tsx` is the contract other extensions use. Player operations sample the current engine, hold and rate
  imperatively for each sentence; these snapshots are not subscriptions or frozen initial values. A separate tracked
  source effect switches the engine and resumes a queue held for pending configuration.
- **The voices:** the browser's `speechSynthesis`; OpenAI's Realtime `gpt-realtime-2.1-mini` (`openai-voice.ts`), with
  the `OPENAI_API_KEY` secret or an API key Pi's `openai` provider holds; or Gemini's `gemini-3.8-flash-tts`
  (`gemini-voice.ts`), one request per clause with the `GEMINI_API_KEY` secret. Both server voices go through the
  `speak` action, which picks the provider by voice name (OpenAI's are lowercase, Gemini's capitalised). They fetch
  each sentence clause by clause and the next sentence while one plays; Gemini makes audio at about real-time speed,
  so it keeps up to three clause requests in flight across the sentence playing and the next one, with a deadline
  that grows with the clause (OpenAI fetches one after another within 20 s). Stopping aborts every request in flight.
  Other extensions can `want(ReadAloudApi)` (`api.ts`) and call `speak(text, voice, signal)` with either provider's
  voice for 24 kHz mono PCM16 (`undefined` without that provider's key). The action wraps the PCM in WAV for the
  player. For browser speech, `speakSystem(text)` (`ui.solid.tsx`) queues the default system voice without cancelling
  speech already playing, and resolves on end or error. The narrator uses both contracts.
- **The Speech setting** is shared by read-aloud and Side chat: voice (Local when Kokoro is configured, including
  a cold worker; System only when Kokoro is known absent), explicit OpenAI or Gemini selections, the OpenAI voice (cedar by default), the Gemini voice (Charon by default) and the speed (1.1× by default), in UI state
  `ext.read-aloud.voice`, `ext.read-aloud.openai-voice` and `ext.read-aloud.rate`. Read aloud owns their controls
  (`SpeechOptions`, `options.solid.tsx`): the playback bar's speed opens them in a small popover, and Side chat settings
  shows the same component. Explicit stored choices are preserved; OpenAI is never selected implicitly. With no stored
  choice and unknown Kokoro configuration, playback waits; gestures synchronously prime only the local audio element
  with silence, preserving iOS's gesture window without rendering speech or unlocking System/OpenAI. Queued speech
  resumes when configuration arrives. Explicit OpenAI stays on its fetched engine even when key availability is unknown
  or absent; the server reports missing keys instead of substituting browser speech. TTS configuration comes from
  read-aloud's status, not local transcription readiness.
- **The button** sits in the hover action row of agent answers and message cards (`messageActions`), between Go back
  and Copy reference; user messages get none. While its message plays it turns into pause.
- **The rewrite** keeps the full text: every sentence and point, in order. The summary model (`summaryModel`, see
  `docs/settings.md`) only drops what does not work heard (code blocks, paths, URLs, shas, `#123` ids, Markdown and
  table marks) and turns list bullets into sentences. Without a summary model, or when its answer is cut off, empty or
  far shorter than the text, a plain strip in code (`text.ts`) is read instead. The `prepare` action
  (`{ text, section }`) splits the message into sections, a short first one so audio starts quickly, and returns one
  rewritten section; the speaker streams each section's sentences into the player as it arrives. The last 200
  sections are cached in memory, so a replay is quick; a restart clears it.
- **The highlight** (`highlight.ts`, `useSpokenText` in `ui.solid.tsx`) marks the part being spoken in any message,
  with the CSS Custom Highlight API: no wrappers in the message's DOM. A message gives its root elements (one, or every
  message of a Side chat reply in order) and its parts in order; each part is found in the rendered text by its letters and digits, so Markdown marks, links and list
  bullets do not matter, and found again whenever the message's DOM changes (while it streams). Side chat replies are
  spoken as written, so their parts are sentences, and the player's sentence maps to its place in the reply
  (`Sentence.at`), which stays right when sentences were skipped (Speak replies turned on mid-reply). The speaker's rewrite changes the
  words, so its parts are the `prepare` sections and the player's sentence maps to the section it came from. While the
  player holds a message (its bar shows), a click on one of its parts plays from there; the speaker prepares from
  that section when it was not read yet. A click never starts reading. Code blocks, tool calls and anything `not-prose` are skipped.
- **The playback bar** (`bar.solid.tsx`) is the one bar for the player, shared with Side chat: Preparing, Reading,
  Speaking or Paused, then paragraph, sentence and time left, the speed (it opens the Speech settings), skip by paragraph or sentence, pause and
  stop, with a progress line. Above the main composer its status opens and scrolls to the message being read; a
  redirected composer shows none; the open Side chat panel shows its own bar, or the speaker's
  (`SpeakerBar`, with Stop and Resume) while the speaker prepares, reads or failed.
  Skips stay off after a failure (Resume retries). It keeps playing when you switch
  conversations. On phones the Media Session API gives lock-screen pause and stop.
