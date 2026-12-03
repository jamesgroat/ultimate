import type { ConversationId, Tx } from '@earendil-works/pi-durable'
import { join } from 'node:path'
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context'
import { defineDoc, ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import type { ExtensionHost } from '../../server/extensions.ts'
import { chapterScriptsRoot } from '../../lib/chapters.ts'
import { readJson, writeJson } from '../../lib/json-file.ts'
import { openQuestion } from '../../lib/message-state.shared.ts'
import { Standing, SubagentsApi } from '../subagents/api.ts'
import { ConversationsApi } from '../conversations/api.ts'
import type { MemoryItem } from '../lineage/refs.ts'
import { TodosApi } from '../todos/api.ts'
import { Memory, Roots } from '../lineage/api.ts'
import { Messages } from '../messages/api.ts'
import type { Question } from '../messages/refs.ts'
import type { Automation } from '../automations/types.shared.ts'
import { AutomationsApi } from '../automations/api.ts'
import { BuiltInDoc, PauseDoc } from './built-ins.ts'
import type { Prepared } from './refs.ts'
import type { Seed } from './types.shared.ts'
import { checkpointEvery } from '../../shared/checkpoint.ts'

export const SeedState = defineDoc<{
  applied?: number
  automations: string[]
  scripts?: Record<string, { status: 'applied' | 'failed'; error?: string }>
}>({
  kind: 'dream.seed',
  checkpointWhen: checkpointEvery(100),
  version: 2,
  migrate: (value) => {
    const legacy = value as unknown as {
      applied?: number
      automations: string[]
      scripts?: string[] | Record<string, { status: 'applied' | 'failed'; error?: string }>
    }
    const { scripts, ...rest } = legacy
    return {
      ...rest,
      ...(scripts === undefined
        ? {}
        : {
            scripts: Array.isArray(scripts)
              ? Object.fromEntries(scripts.map((id) => [id, { status: 'applied' as const }]))
              : scripts,
          }),
    }
  },
  scope: 'conversation',
  history: 'latest',
  fork: 'initial',
  initial: () => ({ automations: [] }),
})

const portableTrigger = (item: Seed['automations'][number]) =>
  (!!item.prompt || !!item.subscribers?.length) && !item.condition?.of.startsWith('#')

const conditionOf = ({
  metric,
  of,
  above,
  cooldownMs,
  idleFor,
}: NonNullable<Automation['condition']>) => ({
  metric,
  of,
  above,
  cooldownMs,
  ...(idleFor ? { idleFor } : {}),
})

const builtInOf = (item: Automation | undefined) =>
  item
    ? {
        enabled: item.enabled,
        ...(item.condition ? { condition: conditionOf(item.condition) } : {}),
      }
    : null

const RUN_LABELS = new Set(['watcher', 'automation'])

export async function openConversations(host: ExtensionHost, tx: Tx): Promise<Seed['open']> {
  const concluded = await host.need(ConversationsApi).concludedIn(tx)
  const roots = new Set((await tx.doc(Roots, ROOT_CONVERSATION_ID)).roots)
  const standing = new Set(Object.values(await tx.doc(Standing, ROOT_CONVERSATION_ID)))
  return host
    .conversations()
    .filter(
      ({ id, ownerTaskId, label }) =>
        ownerTaskId === undefined &&
        !concluded.has(id) &&
        !roots.has(id) &&
        !standing.has(id) &&
        !(label && RUN_LABELS.has(label)),
    )
    .map(({ id, title, label }) => ({ id, title: title ?? `#${id}`, ...(label ? { label } : {}) }))
}

export async function openQuestions(tx: Tx, chapter: string): Promise<Seed['questions']> {
  const questions: Seed['questions'] = []
  for (const message of (await tx.doc(Messages, ROOT_CONVERSATION_ID)).messages) {
    if (!openQuestion(message)) continue
    const asked = {
      ref: `#${message.id}`,
      ...(typeof message.from === 'number' ? { from: message.from } : {}),
    }
    if (message.questions?.length && typeof message.from === 'number')
      questions.push({
        text: message.text,
        ...asked,
        questions: message.questions,
        conversation: message.from,
        message: message.id,
      })
    else if (message.questions?.length && (message.from === 'user' || message.from === 'remote'))
      questions.push({
        text: message.text,
        ...asked,
        questions: message.questions,
        source: { chapter, legacy: { id: message.id, from: message.from } },
      })
    else questions.push({ text: message.text, ...asked })
  }
  return questions
}

export function unmentioned(
  handoff: string,
  open: Seed['open'],
  questions: Seed['questions'],
  ultimate: ConversationId,
) {
  const named = (id: ConversationId) => new RegExp(`#${id}(?!\\d)`).test(handoff)
  const missing = new Map<ConversationId, string>()
  for (const { id, title } of open) if (!named(id)) missing.set(id, `#${id} ${title}`)
  for (const { from, text } of questions)
    if (from !== undefined && from !== ultimate && !named(from) && !missing.has(from))
      missing.set(from, `#${from} asks: ${text}`)
  return [...missing.values()]
}

const prototypeFreeMemoryIndex = () => Object.create(null) as Record<string, MemoryItem>
const detachTransactionOverlays = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
export async function buildSeed(host: ExtensionHost, prepared: Prepared): Promise<Seed> {
  const signal = new AbortController().signal
  const automations = (await host.invoke('automations', 'list', null, signal)) as Automation[]
  const transfers = await host.need(AutomationsApi).exportScripts()
  return host.harness().commit(async (tx) => {
    const roots = (await tx.doc(Roots, ROOT_CONVERSATION_ID)).roots
    const memories = prototypeFreeMemoryIndex()
    const about = new Set<string>()
    for (const root of roots) {
      const source = await tx.doc(Memory, root)
      for (const [slug, memory] of Object.entries(source.memories)) {
        if (slug.startsWith('about-')) about.add(slug)
        if (!memories[slug] || memory.updated > memories[slug].updated) memories[slug] = memory
      }
    }
    const questions = await openQuestions(tx, host.chapter.name)
    const open = await openConversations(host, tx)
    for (const slug of about)
      if (!memories[slug]) throw new Error(`Chapter seed lost user memory ${slug}`)
    const todos = (await host.want(TodosApi)?.listOpen(tx)) ?? []
    const own = (await tx.doc(BuiltInDoc, ROOT_CONVERSATION_ID)).id
    const builtIn = automations.find((item) => item.id === own)
    const ownPause = (await tx.doc(PauseDoc, ROOT_CONVERSATION_ID)).id
    const builtInPause = automations.find((item) => item.id === ownPause)
    const ultimate = (await tx.doc(Standing, ROOT_CONVERSATION_ID)).ultimate
    if (ultimate === undefined) throw new Error('@ultimate has no conversation yet')
    const triggers = automations
      .filter(
        (item) =>
          item.id !== own &&
          item.id !== ownPause &&
          item.enabled &&
          !item.script &&
          (item.schedule || item.event || item.condition),
      )
      .map((item) => {
        const { name, prompt, agent, model, thinking, key } = item
        const standingSubscribers = item.subscribers.filter(
          (s): s is string => typeof s === 'string',
        )
        return {
          name,
          ...(key ? { key } : {}),
          prompt,
          ...(standingSubscribers.length ? { subscribers: standingSubscribers } : {}),
          ...(item.schedule ? { schedule: item.schedule } : {}),
          ...(item.event
            ? {
                event: {
                  name: item.event.name,
                  ...(item.event.where ? { where: item.event.where } : {}),
                },
              }
            : {}),
          ...(item.condition ? { condition: conditionOf(item.condition) } : {}),
          ...(agent ? { agent } : {}),
          ...(model ? { model } : {}),
          ...(thinking ? { thinking } : {}),
        }
      })
    const names = new Set<string>()
    for (const { name } of triggers) {
      if (names.has(name)) throw new Error(`Chapter seed needs unique automation names: ${name}`)
      names.add(name)
    }
    const watchers = automations
      .filter(
        (item) =>
          item.script && (item.scope === 'project' || item.enabled || item.script.state !== 'done'),
      )
      .map(({ id, scope, name, script, prompt, agent, model, thinking }) => ({
        id,
        ...(scope ? { scope } : {}),
        name,
        ask: script!.ask,
        ...(prompt ? { prompt } : {}),
        ...(agent ? { agent } : {}),
        ...(model ? { model } : {}),
        ...(thinking ? { thinking } : {}),
      }))
    return detachTransactionOverlays({
      from: { name: host.chapter.name, number: host.chapter.number },
      learned: prepared.learned,
      memories,
      todos,
      questions,
      open,
      automations: triggers,
      scripts: watchers,
      transfers,
      counts: {
        memories: Object.keys(memories).length,
        todos: todos.length,
        questions: questions.length,
        automations: triggers.length,
        scripts: watchers.length,
      },
      builtIn: builtInOf(builtIn),
      builtInPause: builtInOf(builtInPause),
      continues: { conversation: ultimate, handoff: prepared.handoff },
    })
  }, context)
}

const optionsText = (options: NonNullable<Seed['questions'][number]['options']>) =>
  options
    .map(
      ({ label, key, recommended }) =>
        `${key ? `${key}) ` : ''}${label}${recommended ? ' (recommended)' : ''}`,
    )
    .join('; ')

export const writeSeed = (dir: string, seed: Seed) =>
  writeJson(join(dir, 'seed.json'), { ...seed, version: 3 })

function validateSeedQuestions(value: unknown): void {
  if (!Array.isArray(value)) throw new Error('Invalid typed seed questions')
  for (const [index, item] of value.entries()) {
    const invalid = () => new Error(`Invalid typed seed question ${index + 1}`)
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw invalid()
    const question = item as Question
    if (
      typeof question.text !== 'string' ||
      !question.text.trim() ||
      !['choice', 'multi', 'confirm', 'text', 'scale'].includes(question.kind) ||
      (question.ref !== undefined && typeof question.ref !== 'string') ||
      (question.placeholder !== undefined && typeof question.placeholder !== 'string')
    )
      throw invalid()
    if (question.options !== undefined) {
      if (!Array.isArray(question.options)) throw invalid()
      for (const option of question.options) {
        if (
          !option ||
          typeof option !== 'object' ||
          Array.isArray(option) ||
          typeof option.label !== 'string' ||
          !option.label.trim() ||
          (option.key !== undefined && typeof option.key !== 'string') ||
          (option.detail !== undefined && typeof option.detail !== 'string') ||
          (option.preview !== undefined && typeof option.preview !== 'string') ||
          (option.recommended !== undefined && typeof option.recommended !== 'boolean')
        )
          throw invalid()
      }
    }
    if (question.scale !== undefined) {
      const scale = question.scale
      if (
        !scale ||
        typeof scale !== 'object' ||
        Array.isArray(scale) ||
        !Number.isSafeInteger(scale.min) ||
        !Number.isSafeInteger(scale.max) ||
        (scale.low !== undefined && typeof scale.low !== 'string') ||
        (scale.high !== undefined && typeof scale.high !== 'string')
      )
        throw invalid()
    }
  }
}

function readSeedQuestions(seed: Seed): Seed['questions'] {
  if (!Array.isArray(seed.questions)) throw new Error('Invalid seed questions')
  return seed.questions.map((item): Seed['questions'][number] => {
    if (!item || typeof item.text !== 'string') throw new Error('Invalid seed question')
    if (item.questions !== undefined) validateSeedQuestions(item.questions)
    const old = item as Omit<typeof item, 'from'> & {
      id?: number
      from?: number | 'user' | 'remote'
    }
    if (old.id !== undefined) {
      if (!Number.isSafeInteger(old.id)) throw new Error('Invalid legacy seed message')
      if (typeof old.from === 'number' && Number.isSafeInteger(old.from))
        return {
          ...item,
          ref: `#${old.id}`,
          message: old.id,
          conversation: old.from as ConversationId,
        }
      if (old.from === 'user' || old.from === 'remote')
        return {
          ...item,
          ref: `#${old.id}`,
          source: { chapter: seed.from.name, legacy: { id: old.id, from: old.from } },
        }
      throw new Error(`Invalid legacy seed sender for message ${old.id}`)
    }
    if (typeof item.ref !== 'string') throw new Error('Invalid seed question reference')
    if (item.questions?.length) {
      const source = item.source
      const validSource = source
        ? typeof source.chapter === 'string' &&
          ('legacy' in source
            ? Number.isSafeInteger(source.legacy.id) &&
              (source.legacy.from === 'remote' || source.legacy.from === 'user')
            : Number.isSafeInteger(source.message) && Number.isSafeInteger(source.conversation))
        : Number.isSafeInteger(item.message) && Number.isSafeInteger(item.conversation)
      if (!validSource) throw new Error(`Invalid typed seed card source (${item.ref})`)
    }
    return item
  })
}

const transferId = (transfer: NonNullable<Seed['transfers']>[number]) => {
  if (!transfer || !transfer.automation || typeof transfer.source !== 'string')
    throw new Error('Invalid chapter script transfer envelope')
  const id = 'id' in transfer ? transfer.id : transfer.automation.id
  if (typeof id !== 'string' || !id) throw new Error('Invalid chapter script transfer ID')
  return id
}

function openWorkText({ from, open, questions }: Seed) {
  if (!open.length && !questions.length) return []
  return [
    '',
    `Still open when you fell asleep; read each in ${from.name} before you pick it up:`,
    ...open.map(
      ({ id, title, label }) => `- ${from.name}#${id}${label ? ` (${label})` : ''}: ${title}`,
    ),
    ...questions.map(
      ({ ref, from: asker, text }) =>
        `- Question ${from.name}${ref}${asker === undefined ? '' : ` from ${from.name}#${asker}`}: ${text}`,
    ),
  ]
}

function chapterText(host: ExtensionHost, seed: Seed) {
  const { from } = seed
  return [
    `We just woke up in Chapter ${host.chapter.number} · ${host.chapter.name}. Chapter ${from.number} · ${from.name} stays on disk: read it with codemode \`ultimate.entries(id, { chapter: '${from.name}' })\` / \`search\` / \`conversations\`; ids continue across chapters, so \`#123\` sources and links into it still name one conversation; write cross-chapter links as \`${from.name}#123\`.`,
    ...seed.learned.map((line) => `- ${line}`),
    `Carried: ${Object.entries(seed.counts)
      .map(([kind, count]) => `${count} ${kind}`)
      .join(', ')}.`,
    'Typed open cards were reasked in your name with carried chapter/message/conversation provenance. Their answers reach you; read the source chapter for context when needed.',
    '',
    `Before falling asleep, you wrote this handover to yourself (#${seed.continues.conversation} in ${from.name}):`,
    '<handoff>',
    seed.continues.handoff,
    '</handoff>',
    ...openWorkText(seed),
    '',
    'Greet the user in one or two lines, say you are ready, then continue that work: check what is still open (branches, questions, to-dos) and pick it up. The user may check you in a side chat: what this project is, what is open, what the rules are and who you work with.',
  ].join('\n')
}

export async function applySeed(host: ExtensionHost) {
  const seed = await readJson<Seed | undefined>(join(host.chapter.dir, 'seed.json'), undefined)
  if (!seed) return undefined
  if (seed.version !== undefined && seed.version !== 2 && seed.version !== 3)
    throw new Error('Unsupported chapter seed version')
  if (seed.version !== 3) {
    seed.open ??= []
    seed.version = 3
  }
  const harness = host.harness()
  const state = await harness.snapshot(SeedState, ROOT_CONVERSATION_ID, context)
  const obsoleteUnappliedSeed = state?.applied === undefined && !Array.isArray(seed.learned)
  if (obsoleteUnappliedSeed) {
    host.notice(
      `Chapter ${host.chapter.name} has a seed from an older Ultimate and was not seeded: switch back to ${seed.from.name} with Chapters… and fall asleep again`,
    )
    return undefined
  }
  seed.questions = readSeedQuestions(seed)
  if (state?.applied === undefined) {
    const ultimate = (await harness.conversation(
      await host.need(SubagentsApi).standing('ultimate', context),
      context,
    ))!
    await harness.commit(async function seedDocumentsAndEntry(tx) {
      const receipt = await tx.doc(SeedState, ROOT_CONVERSATION_ID)
      if (receipt.applied !== undefined) return
      const memory = await tx.doc(Memory, ROOT_CONVERSATION_ID)
      Object.assign(memory.memories, seed.memories)
      const todos = host.want(TodosApi)
      if (todos) {
        const carried: Seed['todos'] = [
          ...seed.todos,
          ...seed.questions
            .filter((item) => !item.questions?.length)
            .map(({ ref, text, options }) => ({
              owner: 'user' as const,
              text: `Open question (${seed.from.name}${ref}): ${text}${options ? ` · options: ${optionsText(options)}` : ''}`,
            })),
          ...seed.scripts
            .filter(
              (item) =>
                item.scope !== 'project' && !seed.transfers?.some((t) => transferId(t) === item.id),
            )
            .map(({ id, name, ask, prompt, agent }) => ({
              owner: 'ultimate' as const,
              text: `Recreate script ${id} (${name}): ${ask}${prompt ? ` · prompt: ${prompt}${agent ? ` (agent ${agent})` : ''}` : ''} · tested run file and state: ${join(chapterScriptsRoot(host.userHome, host.home, seed.from.name), id)}/run and state/`,
            })),
          ...seed.automations
            .filter((item) => !portableTrigger(item))
            .map(({ name, schedule, event, condition }) => ({
              owner: 'ultimate' as const,
              text: `Recreate ${schedule ? 'schedule' : event ? 'event' : 'context'} automation (${name}) with new ${condition?.of.startsWith('#') ? 'conversation target' : 'subscribers'}: ${JSON.stringify(schedule ?? event ?? condition)}`,
            })),
        ]
        for (const item of carried) await todos.addCarried(tx, item)
      }
      const log = await tx.doc(Messages, ROOT_CONVERSATION_ID)
      for (const item of seed.questions) {
        if (!item.questions?.length) continue
        if (!item.source && (item.conversation === undefined || item.message === undefined))
          throw new Error('Carried card has no source conversation or message')
        log.messages.push({
          id: log.next++,
          from: ultimate.id,
          to: 'user',
          text: item.text,
          at: Date.now(),
          reply: true,
          state: 'delivered',
          questions: item.questions,
          carried: item.source ?? {
            chapter: seed.from.name,
            message: item.message!,
            conversation: item.conversation!,
          },
        })
      }
      await ultimate.admit(tx, {
        type: 'input',
        requestId: `dream.chapter:${host.chapter.name}`,
        content: chapterText(host, seed),
        entry: {
          kind: 'dream.chapter',
          data: {
            from: seed.from,
            number: host.chapter.number,
            name: host.chapter.name,
            learned: seed.learned,
            carried: seed.counts,
          },
        },
        whenBusy: 'followUp',
      })
      receipt.applied = Date.now()
    }, context)
  }
  const signal = new AbortController().signal
  const schedulersAfterSeedCommit = seed.automations
  for (const automation of schedulersAfterSeedCommit) {
    if (!portableTrigger(automation)) continue
    const receipt = await harness.snapshot(SeedState, ROOT_CONVERSATION_ID, context)
    const uniqueNameAlreadyRecreated = receipt?.automations.includes(automation.name)
    if (uniqueNameAlreadyRecreated) continue
    await host.invoke(
      'automations',
      'create',
      { ...automation, key: automation.key ?? `seed:${host.chapter.name}:${automation.name}` },
      signal,
    )
    await harness.commit(async (tx) => {
      const saved = await tx.doc(SeedState, ROOT_CONVERSATION_ID)
      if (!saved.automations.includes(automation.name)) saved.automations.push(automation.name)
    }, context)
  }
  for (const transfer of seed.transfers ?? []) {
    const id = transferId(transfer)
    const receipt = await harness.snapshot(SeedState, ROOT_CONVERSATION_ID, context)
    if (receipt?.scripts?.[id]) continue
    let error: string | undefined
    try {
      await host.need(AutomationsApi).adoptScript(transfer, `seed:${seed.from.name}:${id}`)
    } catch (failure) {
      error = String(failure)
    }
    await harness.commit(async (tx) => {
      const saved = await tx.doc(SeedState, ROOT_CONVERSATION_ID)
      saved.scripts ??= {}
      if (saved.scripts[id]) return
      saved.scripts[id] = error ? { status: 'failed', error } : { status: 'applied' }
      if (error) {
        const text = `Chapter transfer failed for ${id} (${transfer.automation.name}): ${error}. Recreate script from ${transfer.source}; source files retained.`
        const todos = host.want(TodosApi)
        if (todos) await todos.addCarried(tx, { owner: 'ultimate', text })
        else host.notice(text)
      }
    }, context)
  }
  harness.resume()
  return seed
}
