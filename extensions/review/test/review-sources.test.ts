import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { git } from '../../../lib/git.ts'
import { fauxServer, post, removeTemp, temp } from '../../../test/helpers.ts'
import { context } from '../../../server/harness.ts'
import { fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux'
import type { ConversationId } from '@earendil-works/pi-durable'

it('uses a registered configured repository provider without trusting browser paths or foreign conversation trailers', async () => {
  const home = await temp('ultimate-review-sources-')
  const project = join(home, 'project')
  const checkout = join(home, 'checkout')
  const extension = join(project, '.ultimate/extensions/repository-provider')
  await mkdir(extension, { recursive: true })
  await mkdir(checkout)
  await git(checkout, 'init', '-q', '-b', 'main')
  await git(checkout, 'config', 'user.name', 'Test')
  await git(checkout, 'config', 'user.email', 'test@example.invalid')
  await writeFile(join(checkout, 'file.txt'), 'first\n')
  await git(checkout, 'add', '.')
  await git(checkout, 'commit', '-qm', 'Initial')
  await git(checkout, 'checkout', '-qb', 'feature')
  await writeFile(join(checkout, 'file.txt'), 'second\n')
  await git(checkout, 'commit', '-qam', 'Change\n\nUltimate-Conversation: 2')
  const settings = {
    reviewRepositories: {
      repositories: [{ id: 'app', label: 'App', path: checkout, base: 'main' }],
    },
  }
  const settingsFile = join(project, '.ultimate/settings.json')
  await writeFile(settingsFile, JSON.stringify(settings))
  await writeFile(join(extension, 'README.md'), 'A trusted repository provider for the test.')
  await writeFile(
    join(extension, 'server.ts'),
    `
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
export default async function(host) {
  const { ReviewSources } = await import(pathToFileURL(join(host.ultimateRoot, 'extensions/review/api.ts')).href)
  const configured = async () => (await host.projectSettings()).reviewRepositories.repositories
  host.implement(ReviewSources, {
    async resolve(source) {
      const repo = (await configured()).find(repo => source === repo.id + ':checkout')
      if (!repo) throw new Error('Unknown trusted source')
      return { cwd: repo.path, label: repo.label, base: repo.base }
    },
    async ranges() { return [{ spec: 'branch:feature', group: 'Branches', label: 'feature' }] },
  })
  return { name: 'repository-provider' }
}
export const actions = {
  list: async (_, { host }) => (await host.projectSettings()).reviewRepositories.repositories.map(repo => ({ source: repo.id + ':checkout', label: repo.label })),
}
`,
  )
  const server = await fauxServer({
    ultimateRoot: resolve('.'),
    projectRoot: project,
    userHome: home,
    home: join(home, 'state'),
  })
  const call = async (action: string, args: unknown, name = 'review') =>
    (await post(server, `/api/extensions/${name}/actions/${action}`, { args })).data
  try {
    expect((await call('list', null, 'repository-provider')).result).toEqual([
      { source: 'app:checkout', label: 'App' },
    ])
    const source = 'app:checkout'
    expect((await call('ranges', { source })).result).toEqual([
      { spec: 'branch:feature', group: 'Branches', label: 'feature' },
    ])
    const diff = (await call('diff', { source, spec: 'branch:feature', cwd: '/forged' })).result
    expect(diff).toMatchObject({
      source,
      sourceLabel: 'App',
      kind: 'branch',
      files: [{ path: 'file.txt', status: 'modified', additions: 1, deletions: 1 }],
    })
    const recipient = (await post(server, '/api/conversations', { title: 'Recipient' })).data
      .id as ConversationId
    const suggested = (await call('recipient', { source, spec: 'HEAD' })).result.conversation
    expect(suggested).not.toBe(recipient)
    server.host.faux!.setResponses([fauxAssistantMessage('Review received.')])
    const comments = [
      { file: 'file.txt', side: 'new', start: 1, end: 1, excerpt: 'second', text: 'Fix this.' },
    ]
    expect(
      (
        await call('send', {
          source,
          spec: 'HEAD',
          conversation: recipient,
          comments,
          sourceLabel: 'Forged',
          cwd: '/forged',
        })
      ).result,
    ).toEqual({ conversation: recipient })
    await server.harness.waitForIdle(context)
    const conversation = (await server.harness.conversation(recipient, context))!
    const review = (await conversation.context(context)).entries.find(
      (entry) => entry.kind === 'review.comments',
    )
    expect(review?.data).toEqual({
      source,
      sourceLabel: 'App',
      cwd: checkout,
      spec: 'HEAD',
      comments,
      device: 'desktop other',
    })
    await writeFile(settingsFile, JSON.stringify({ reviewRepositories: { repositories: [] } }))
    expect((await call('diff', { source, spec: 'HEAD' })).error).toContain('Unknown trusted source')
    expect(
      (await call('send', { source, spec: 'HEAD', conversation: recipient, comments })).error,
    ).toContain('Unknown trusted source')
  } finally {
    await server.close()
    await removeTemp(home)
  }
})
