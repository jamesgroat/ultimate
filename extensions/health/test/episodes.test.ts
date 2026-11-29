import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import { fauxProvider } from '@earendil-works/pi-ai/providers/faux'
import { afterEach, expect, it } from 'vitest'
import { prepareHarness } from '../../../server/harness.ts'
import {
  apis,
  createTestExtensionHost,
  eventHost,
  removeTemps,
  temp,
} from '../../../test/helpers.ts'
import health, { OutagesState } from '../server.ts'
import { HealthApi } from '../api.ts'
import { Changed } from '../refs.ts'
import { reportFailure } from '../episodes.ts'

afterEach(removeTemps)

it('opens, updates and closes one persisted Inbox episode for a provider outage', async () => {
  const home = await temp()
  const prepared = await prepareHarness({
    home,
    ultimateRoot: home,
    userHome: home,
    faux: fauxProvider(),
  })
  const opened = await prepared.open()
  try {
    const services = apis()
    const events = eventHost(() => opened.harness, 'health')
    await events.start()
    health(
      createTestExtensionHost({
        ...services,
        userHome: home,
        emit: events.emit,
        modelRuntime: { getProviderAuthStatus: () => ({ configured: true }) },
        harness: () => opened.harness,
        onOpen: () => {},
        react: () => {},
      }),
    )
    const service = services.need(HealthApi)
    const read = () =>
      opened.harness.snapshot(OutagesState, ROOT_CONVERSATION_ID, BACKGROUND_CONTEXT)
    await service.report(reportFailure('typesafe', '402 out of credits sk-secret'))
    const first = (await read())!.providers.typesafe
    expect(first.failure).toBe('billing')
    await service.report({ provider: 'typesafe', ok: false, failure: 'auth' })
    expect(await service.providers()).toMatchObject([
      { provider: 'typesafe', state: 'failing', cause: 'auth' },
    ])
    expect(
      (await events.eventLog.recent({ events: [Changed] })).map((event) => event.data),
    ).toContainEqual({ provider: 'typesafe', state: 'failing', error: '401' })
    await service.report({ provider: 'typesafe', ok: false, failure: 'usage', resetsAt: 123 })
    const updated = await read()
    expect(Object.keys(updated!.providers)).toEqual(['typesafe'])
    expect(updated!.providers.typesafe).toMatchObject({
      since: first.since,
      failure: 'usage',
      resetsAt: 123,
    })
    expect(JSON.stringify(updated)).not.toContain('sk-secret')
    await service.report({ provider: 'typesafe', ok: true })
    expect((await read())!.providers).toEqual({})
    expect(await service.providers()).toMatchObject([{ provider: 'typesafe', state: 'ok' }])
    expect(
      (await events.eventLog.recent({ events: [Changed] })).map((event) => event.data),
    ).toContainEqual({ provider: 'typesafe', state: 'ok' })
  } finally {
    await opened.close()
  }
})
