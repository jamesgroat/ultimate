import { expect, it } from 'vitest'
import { externalUrl } from '../shared/external-link.ts'

it('accepts external HTTP(S) links and rejects local links and other schemes', () => {
  expect(externalUrl('https://example.com/path?q=1')).toBe('https://example.com/path?q=1')
  expect(externalUrl('http://example.com')).toBe('http://example.com/')
  for (const value of [
    undefined,
    'invalid',
    'file:///tmp/a',
    'javascript:alert(1)',
    'https://localhost',
    'http://ultimate.localhost:4747',
    'http://127.1',
    'http://[::1]',
    'http://[::ffff:127.0.0.1]:4747',
    'http://localhost.:4747',
    'https://user:pass@example.com',
  ])
    expect(() => externalUrl(value)).toThrow(/URL/)
})
