import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import { openExternal } from '../server/open-external.ts'

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn<(...args: unknown[]) => EventEmitter>() }))
vi.mock('node:child_process', () => ({ spawn }))

it('waits for the launcher and reports nonzero exits so the client can fall back', async () => {
  const child = new EventEmitter()
  spawn.mockReturnValue(child)
  const opened = openExternal('https://example.com/')
  child.emit('spawn')
  child.emit('exit', 1, null)
  await expect(opened).rejects.toThrow('Default browser launcher failed: 1')
  expect(spawn).toHaveBeenCalledWith(
    expect.stringMatching(/^(open|xdg-open)$/),
    ['https://example.com/'],
    { detached: true, stdio: 'ignore' },
  )
})
