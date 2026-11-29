import { resolve } from 'node:path'
import { AgentDoc } from '@earendil-works/pi-durable'
import { fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai/providers/faux'
import { expect, it } from 'vitest'
import { context, prepareHarness } from '../../../server/harness.ts'
import type { OpenHost } from '../../../server/harness.ts'
import { Metadata } from '../../../server/metadata.ts'
import type { ExtensionHost } from '../../../server/extensions.ts'
import type { ActionContext } from '../../../server/actions.ts'
import { temp } from '../../../test/helpers.ts'
import { BeforeInput, Family, Selection } from '../api.ts'
import type { BeforeInputService } from '../api.ts'
import models, { actions } from '../server.ts'

async function fixture(policy?: BeforeInputService) {
  const home = await temp()
  const faux = fauxProvider({ models: [{ id: 'first' }, { id: 'second' }] })
  const prepared = await prepareHarness({
    ultimateRoot: resolve('.'),
    projectRoot: home,
    userHome: home,
    home,
    faux,
  })
  let opened: OpenHost
  const host = {
    ...prepared,
    metadata: Metadata,
    harness: () => opened.harness,
    models: async () => faux.models.map((model) => ({ ...model, available: true })),
    want: (api: { name: string }) => (api.name === BeforeInput.name ? policy : undefined),
    resource: (_key: string, create: () => unknown) => create(),
    onOpen: () => {},
    onClose: () => {},
  } as unknown as ExtensionHost
  prepared.registry.install(models(host))
  opened = await prepared.open()
  return {
    host,
    faux,
    get opened() {
      return opened
    },
    select: (modelId: string, family?: string) =>
      actions.select({ model: { provider: 'faux', modelId }, family: family ?? null }, {
        host,
        conversationId: opened.root.id,
      } as ActionContext),
    async reopen() {
      await opened.close()
      opened = await prepared.open()
    },
    close: () => opened.close(),
  }
}

it('persists manual model and family intent across reopen, including picking the current model', async () => {
  const f = await fixture()
  try {
    await f.select('second', 'review')
    const id = f.opened.root.id
    const selected = await f.opened.harness.snapshot(Selection, id, context)
    expect(selected).toMatchObject({
      mode: 'manual',
      model: { provider: 'faux', modelId: 'second' },
    })
    expect(selected?.selectedAt).toEqual(expect.any(Number))
    await f.reopen()
    expect(await f.opened.harness.snapshot(Selection, id, context)).toEqual(selected)
    expect(await f.opened.harness.snapshot(Family, id, context)).toEqual({ name: 'review' })
    await f.select('second')
    expect((await f.opened.harness.snapshot(Selection, id, context))?.mode).toBe('manual')
    expect(await f.opened.harness.snapshot(Family, id, context)).toEqual({ name: null })
  } finally {
    await f.close()
  }
})

it('refuses input transactionally or switches before the first model call', async () => {
  let refuse = true
  let calls = 0
  const f = await fixture({
    async beforeInput(tx, id) {
      ;(await tx.doc(AgentDoc, id)).model = { provider: 'faux', modelId: 'second' }
      ;(await tx.doc(Selection, id)).mode = 'auto'
      if (refuse) throw new Error('Policy refused input')
    },
  })
  try {
    await f.select('first')
    const id = f.opened.root.id
    const selection = await f.opened.harness.snapshot(Selection, id, context)
    f.faux.setResponses([
      (_transcript, _options, _state, model) => {
        expect(model.id).toBe('second')
        calls++
        return fauxAssistantMessage('safe response')
      },
    ])
    await expect(
      f.opened.root.submit({ type: 'input', content: 'refuse' }, context),
    ).rejects.toThrow('Policy refused input')
    expect(calls).toBe(0)
    expect(await f.opened.harness.snapshot(Selection, id, context)).toEqual(selection)
    expect((await f.opened.harness.snapshot(AgentDoc, id, context))?.model?.modelId).toBe('first')
    refuse = false
    const accepted = await f.opened.root.submit({ type: 'input', content: 'switch' }, context)
    expect((await accepted.wait(context)).status).toBe('done')
    expect(calls).toBe(1)
    expect((await f.opened.harness.snapshot(AgentDoc, id, context))?.model?.modelId).toBe('second')
  } finally {
    await f.close()
  }
})
