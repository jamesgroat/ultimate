import { expect, it } from 'vitest'
import { inboxCount, inboxStatus } from '../../items.web.ts'

it('only gives an exact waiting count when local messages and all providers are fresh', () => {
  expect(inboxCount(0, inboxStatus(false, []))).toBe('?')
  expect(inboxCount(2, inboxStatus(true, [{ state: 'partial' }]))).toBe('2+')
  expect(
    inboxStatus(true, [
      { state: 'loading' },
      { state: 'partial' },
      { state: 'error', text: 'Peer unavailable' },
    ]),
  ).toMatchObject({ state: 'error', text: expect.stringContaining('Peer unavailable') })
  expect(inboxStatus(true, [{ state: 'complete' }])).toEqual({ state: 'complete' })
  expect(inboxCount(0, inboxStatus(true, []))).toBe('0')
})
