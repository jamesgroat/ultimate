import { flush } from 'solid-js'
import { expect, it, vi } from 'vitest'
import { renderSolid } from '../../../../test/web/solid-dom-setup.ts'

vi.mock('../../../../web/src/sdk/client.ts', async () => {
  const { createStore } = await import('../../../../web/src/sdk/store.ts')
  const { createUiState } = await import('../../../../web/src/sdk/ui-state.ts')
  return {
    store: createStore(),
    uiState: createUiState(undefined),
    api: {},
    registry: {
      getSnapshot: () => [
        {
          name: 'local',
          version: 1,
          extension: {
            link: () => <span data-local />,
            inlineCode: () => <span data-local />,
            codeBlocks: { text: () => <span data-local /> },
          },
        },
      ],
      subscribe: () => () => {},
    },
  }
})

import { Markdown } from '../../../../web/src/components/markdown/markdown.solid.tsx'

it('scopes peer mentions, links, images and option previews without invoking local renderers', () => {
  const text =
    '#123 #123/456 [branch](?conversation=4) [bad](http://localhost:4747/) `#123`\n\n```text\ncode\n```\n\n![shot][image]\n\n<img src="http://localhost:4747/private.png">\n\n[image]: shots/one.png'
  const local = renderSolid(() => <Markdown text={text} />)
  flush()
  expect(local.querySelectorAll('[data-local]').length).toBeGreaterThan(0)
  const remote = renderSolid(() => (
    <Markdown text={text} origin={{ url: 'https://peer.example/app/' }} />
  ))
  flush()
  expect(remote.querySelector('[data-local]')).toBeNull()
  expect(
    [...remote.querySelectorAll('[data-href]')].map((node) => node.getAttribute('data-href')),
  ).toEqual([
    'https://peer.example/app/?conversation=123',
    'https://peer.example/app/?conversation=4',
  ])
  expect(remote.querySelector('img')?.src).toBe('https://peer.example/app/shots/one.png')
  expect(remote.innerHTML).not.toContain('localhost')
  expect(remote.textContent).toContain('#123/456')
})
