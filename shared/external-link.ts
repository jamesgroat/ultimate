export function localHostname(hostname: string) {
  hostname = hostname.replace(/\.$/, '')
  return (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === '[::1]' ||
    /^127\.\d+\.\d+\.\d+$/.test(hostname) ||
    /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]+\]$/.test(hostname)
  )
}

export function externalUrl(value: unknown) {
  if (typeof value !== 'string') throw new Error('Expected an external HTTP(S) URL')
  const url = new URL(value)
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    localHostname(url.hostname) ||
    url.username ||
    url.password
  )
    throw new Error('Expected an external HTTP(S) URL')
  return url.href
}
