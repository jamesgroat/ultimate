import { spawn } from 'node:child_process'
import { externalUrl } from '../shared/external-link.ts'

export async function openExternal(value: unknown) {
  const url = externalUrl(value)
  const command =
    process.platform === 'darwin' ? 'open' : process.platform === 'linux' ? 'xdg-open' : undefined
  if (!command) throw new Error('Opening external links is not supported on this platform')
  const child = spawn(command, [url], { detached: true, stdio: 'ignore' })
  await new Promise<void>((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code, signal) => {
      if (code === 0) resolve()
      else reject(new Error(`Default browser launcher failed: ${signal ?? code}`))
    })
  })
  console.info('Opened external link with default browser:', new URL(url).hostname)
}
