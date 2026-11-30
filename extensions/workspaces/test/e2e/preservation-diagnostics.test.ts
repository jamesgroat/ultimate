import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { git } from '../../../../lib/git.ts'
import { NoticeEvent } from '../../../../shared/events.ts'
import { fauxServer, post, removeTemp, temp, until } from '../../../../test/helpers.ts'

it.each([false, true])('preservation diagnostics with inspection failure: %s', async (broken) => {
  const directory = await temp('ultimate-preservation-diagnostics-')
  const project = join(directory, 'project')
  const home = join(directory, 'state')
  const path = join(home, 'worktrees', 'retained')
  await mkdir(project)
  await git(project, 'init', '-b', 'main')
  await git(project, 'config', 'user.name', 'Test')
  await git(project, 'config', 'user.email', 'test@example.com')
  await git(project, 'commit', '--allow-empty', '-m', 'base')
  await git(project, 'worktree', 'add', path, '-b', 'retained')
  await writeFile(join(path, 'draft.txt'), 'draft')
  if (broken) await writeFile(join(path, '.git'), `gitdir: ${join(directory, 'missing')}\n`)
  const server = await fauxServer({
    ultimateRoot: resolve('.'),
    projectRoot: project,
    userHome: directory,
    home,
  })
  try {
    await until(async () => {
      const result = await post(server, '/api/extensions/workspaces/actions/preserved', {
        args: null,
      })
      return (result.data.result as string[]).includes(path)
    })
    await until(async () => {
      const result = await post(server, '/api/extensions/activity/actions/page', {
        args: { kinds: [NoticeEvent.name] },
      })
      const page = result.data.result as { events: { data: { level: string; message: string } }[] }
      return page.events.some(
        (event) => event.data.level === 'info' && event.data.message.includes(path),
      )
    })
    if (broken)
      await until(() =>
        server.system
          .current()
          .extensionDiagnostics.some((message) =>
            message.includes(`Could not inspect unrecorded worktree ${path}:`),
          ),
      )
    expect(
      server.system
        .current()
        .extensionDiagnostics.map((message) =>
          message.includes(`Could not inspect unrecorded worktree ${path}:`),
        ),
    ).toEqual(broken ? [true] : [])
  } finally {
    await server.close()
    await removeTemp(directory)
  }
})
