import { expect, it, vi } from 'vitest'
import { overlays, subscribeViewport, viewport } from '../../web/src/sdk/viewport.ts'

it('keeps 768px tablets and wide primary-touch devices out of desktop, but not mouse-driven touch laptops', () => {
  let width = 767
  let coarse = true
  const listeners = new Map<string, Set<() => void>>()
  vi.stubGlobal('matchMedia', (query: string) => {
    const handlers = new Set<() => void>()
    listeners.set(query, handlers)
    return {
      get matches() {
        return query === '(pointer: coarse)'
          ? coarse
          : query === '(any-pointer: coarse)' || width >= Number(/(\d+)px/.exec(query)![1])
      },
      addEventListener: (_: string, fn: () => void) => handlers.add(fn),
      removeEventListener: (_: string, fn: () => void) => handlers.delete(fn),
    }
  })
  expect(viewport()).toBe('phone')
  width = 768
  expect(viewport()).toBe('tablet')
  width = 1366
  expect(viewport()).toBe('tablet')
  expect(overlays('panels')).toBe(true)
  expect(overlays('sidebar')).toBe(false)
  const seen: string[] = []
  const off = subscribeViewport(() => seen.push(viewport()))
  coarse = false
  for (const fn of listeners.get('(pointer: coarse)')!) fn()
  expect(seen).toEqual(['desktop'])
  off()
  expect([...listeners.values()].every((handlers) => handlers.size === 0)).toBe(true)
  vi.unstubAllGlobals()
})
