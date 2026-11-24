import type { ConversationId, Cursor, Tx } from '@earendil-works/pi-durable'
import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import { Memory, Roots } from './api.ts'
import type { MemoryItem } from './refs.ts'

export const MEMORY_LIMIT = 150
export const MEMORY_SLUG = /^[a-z0-9][a-z0-9-]{0,47}$/
const KINDS = ['decision', 'fact', 'lesson', 'archive'] as const
export const LINE_CHARS = 120
export const BODY_CHARS = 2000
export const ARCHIVE_BODY_CHARS = 10000
const bodyLimit = (kind: MemoryItem['kind']) =>
  kind === 'archive' ? ARCHIVE_BODY_CHARS : BODY_CHARS

export const MEMORY_RULES = `slug kebab-case, matching ${MEMORY_SLUG.source} (at most 48 characters); line a single line of at most ${LINE_CHARS} characters; body at most ${BODY_CHARS} characters, ${ARCHIVE_BODY_CHARS} for kind archive; at most ${MEMORY_LIMIT} memories per root`

export type MemoryOp =
  | {
      op: 'add'
      slug: string
      kind: MemoryItem['kind']
      line: string
      body: string
      source?: string
    }
  | {
      op: 'update'
      slug: string
      kind?: MemoryItem['kind']
      line?: string
      body?: string
      source?: string
    }
  | { op: 'delete'; slug: string }

function opLabel(value: unknown, index: number) {
  const slug = value && typeof value === 'object' ? (value as { slug?: unknown }).slug : undefined
  return `Op ${index + 1}${typeof slug === 'string' && slug ? ` (${slug})` : ''}`
}

function parseOp(value: unknown, index: number): MemoryOp | string[] {
  const problems: string[] = []
  const fail = (why: string) => problems.push(`${opLabel(value, index)}: ${why}`)
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail('expected an object')
    return problems
  }
  const { op, slug, kind, line, body, source } = value as Record<string, unknown>
  if (op !== 'add' && op !== 'update' && op !== 'delete') fail('op must be add, update or delete')
  if (typeof slug !== 'string' || !MEMORY_SLUG.test(slug))
    fail(`slug must match ${MEMORY_SLUG.source}, got ${JSON.stringify(slug)}`)
  if (op === 'delete') return problems.length ? problems : { op, slug: slug as string }
  const fields: { kind?: MemoryItem['kind']; line?: string; body?: string; source?: string } = {}
  if (kind !== undefined) {
    if (!KINDS.includes(kind as MemoryItem['kind']))
      fail('kind must be decision, fact, lesson or archive')
    else fields.kind = kind as MemoryItem['kind']
  }
  if (line !== undefined) {
    if (typeof line !== 'string' || !line.trim() || /\n/.test(line.trim()))
      fail('line must be one non-empty line')
    else if (line.trim().length > LINE_CHARS)
      fail(
        `line is ${line.trim().length} characters; it must be at most ${LINE_CHARS}: shorten it and move detail into the body`,
      )
    else fields.line = line.trim()
  }
  if (body !== undefined) {
    if (typeof body !== 'string' || !body.trim()) fail('body must be non-empty text')
    else fields.body = body.trim()
  }
  if (source !== undefined) {
    if (typeof source !== 'string' || !/^#\d+(\/\d+)?$/.test(source))
      fail('source must be #<conversation>/<entry>')
    else fields.source = source
  }
  if (problems.length) return problems
  if (op === 'update') {
    if (!Object.keys(fields).length) fail('update changes nothing')
    return problems.length ? problems : { op, slug: slug as string, ...fields }
  }
  if (!fields.kind || !fields.line || !fields.body) {
    fail('add needs kind, line and body')
    return problems
  }
  return {
    op: op as 'add',
    slug: slug as string,
    kind: fields.kind,
    line: fields.line,
    body: fields.body,
    ...fields,
  }
}

export async function applyMemoryOps(
  tx: Tx,
  root: ConversationId,
  ops: readonly unknown[],
  now = Date.now(),
) {
  if (!(await tx.doc(Roots, ROOT_CONVERSATION_ID)).roots.includes(root))
    throw new Error(`#${root} is not a listed root`)
  if (!Array.isArray(ops)) throw new Error('ops must be a list')
  const parsed = ops.map(parseOp)
  const problems: string[] = []
  const doc = await tx.doc(Memory, root)
  const validatedBatchBeforeAnyWrite = new Map(Object.entries(doc.memories))
  const done: Record<MemoryOp['op'], string[]> = { add: [], update: [], delete: [] }
  for (const [index, op] of parsed.entries()) {
    if (Array.isArray(op)) {
      problems.push(...op)
      continue
    }
    const current = validatedBatchBeforeAnyWrite.get(op.slug)
    const label = opLabel(op, index)
    if (op.op === 'add') {
      if (current) {
        problems.push(`${label}: ${op.slug} exists; update it instead`)
        continue
      }
      const { slug: _, op: __, ...item } = op
      validatedBatchBeforeAnyWrite.set(op.slug, { ...item, updated: now })
    } else if (!current) {
      problems.push(`${label}: no memory ${op.slug}`)
      continue
    } else if (op.op === 'delete') validatedBatchBeforeAnyWrite.delete(op.slug)
    else {
      const { slug: _, op: __, ...fields } = op
      validatedBatchBeforeAnyWrite.set(op.slug, { ...current, ...fields, updated: now })
    }
    const item = validatedBatchBeforeAnyWrite.get(op.slug)
    const characters = item ? (item.body.match(/./gsu)?.length ?? 0) : 0
    if (item && characters > bodyLimit(item.kind))
      problems.push(
        item.kind === 'archive'
          ? `Op ${index + 1}: body is ${characters} characters; an archive body must be at most ${ARCHIVE_BODY_CHARS}: shorten the entry so it stays whole under one slug`
          : `Op ${index + 1}: body is ${characters} characters; a ${item.kind} body must be at most ${BODY_CHARS}: shorten it or split it across memories`,
      )
    done[op.op].push(op.slug)
  }
  if (problems.length)
    throw new Error(
      problems.length === 1
        ? problems[0]
        : `${problems.length} problems; nothing was written:\n${problems.join('\n')}`,
    )
  if (validatedBatchBeforeAnyWrite.size > MEMORY_LIMIT)
    throw new Error(
      `${validatedBatchBeforeAnyWrite.size} memories exceed the limit of ${MEMORY_LIMIT}; merge or delete some instead of adding`,
    )
  if (!parsed.length) return 'No changes.'
  for (const slug of Object.keys(doc.memories))
    if (!validatedBatchBeforeAnyWrite.has(slug)) delete doc.memories[slug]
  for (const [slug, item] of validatedBatchBeforeAnyWrite)
    if (JSON.stringify(doc.memories[slug]) !== JSON.stringify(item)) doc.memories[slug] = item
  return `${[...said('Added', done.add), ...said('updated', done.update), ...said('deleted', done.delete)].join('; ')} in #${root}'s memory.`
}

const said = (verb: string, slugs: string[]) =>
  slugs.length ? [`${verb} ${[...new Set(slugs)].join(', ')}`] : []

const day = (at: number) => new Date(at).toISOString().slice(0, 10)

export function memoryIndex(memories: Record<string, MemoryItem>) {
  return Object.keys(memories)
    .toSorted()
    .map((slug) => {
      const { kind, line, updated } = memories[slug]
      return `${slug} [${kind}] — ${line} (updated ${day(updated)})`
    })
}

export function memoryText(slug: string, item: MemoryItem) {
  return [
    `${slug} [${item.kind}] — ${item.line} (updated ${day(item.updated)})`,
    ...(item.source ? [`Source: ${item.source}`] : []),
    '',
    item.body,
  ].join('\n')
}

async function recentLandingsBeforeTableWrites(tx: Tx, root: ConversationId, limit: number) {
  const lines: string[] = []
  let cursor: Cursor | undefined
  do {
    const page = await tx.scanEntries({ conversationId: root }, 100, cursor)
    for (const entry of page.items) {
      const data = (entry.data ?? {}) as Record<string, unknown>
      if (entry.kind !== 'lineage.note' || data.source !== 'lander' || typeof data.sha !== 'string')
        continue
      const name = [data.feature, data.title].filter((part) => typeof part === 'string' && part)
      lines.push(
        `- ${data.sha.slice(0, 7)} ${name.join(': ') || 'landing'}${typeof data.from === 'number' ? ` (#${data.from})` : ''}`,
      )
      if (lines.length === limit) return lines
    }
    cursor = page.next
  } while (cursor)
  return lines
}

export async function memoryBrief(tx: Tx, root: ConversationId) {
  const { memories } = await tx.doc(Memory, root)
  if (!Object.keys(memories).length) return undefined
  const landings = await recentLandingsBeforeTableWrites(tx, root, 10)
  const text = [
    `<project_memory root="#${root}">`,
    ...memoryIndex(memories),
    '</project_memory>',
    ...(landings.length ? ['Recent landings (newest first):', ...landings] : []),
    `The full project context (every branch, abstract and landing) is root #${root}: read it with codemode \`ultimate.entries(${root})\` or \`ultimate.search(text)\`; read a memory with \`memory {read: slug}\`; \`git log\` has the commits.`,
  ].join('\n')
  return { text }
}
