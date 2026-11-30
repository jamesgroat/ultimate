import { flush } from 'solid-js'
import { expect, it, vi } from 'vitest'
import { ExtensionName } from '@/sdk/solid'
import { renderSolid } from '../../../../test/web/solid-dom-setup.ts'

vi.mock('../../../inbox/ui.solid.tsx', () => ({
  Waiting: () => ({
    entries: () => [],
    failures: null,
    status: () => ({ state: 'error', text: 'An Inbox source failed; waiting count unknown.' }),
  }),
}))
vi.mock('@/sdk/solid', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/sdk/solid')>()),
  useEnabled: () => () => true,
}))

import { TodoList } from '../../panel.solid.tsx'

it('withholds the all-clear while an Inbox source is incomplete', () => {
  const container = renderSolid(() => (
    <ExtensionName value="todos">
      <TodoList />
    </ExtensionName>
  ))
  flush()
  expect(container.textContent).not.toContain('Nothing open')
  expect(container.querySelector('[data-todo-inbox-incomplete]')?.textContent).toContain(
    'An Inbox source failed; waiting count unknown.',
  )
})
