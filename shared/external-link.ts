export function localHostname(hostname: string) {
  return (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === '[::1]' ||
    hostname.startsWith('127.')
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
