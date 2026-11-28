import { externalUrl, localHostname } from '../../../shared/external-link.ts'
import { api } from './client.ts'

export function usesHostBrowser() {
  return localHostname(location.hostname) && window.matchMedia('(display-mode: standalone)').matches
}

/** Opens external links in the local app window's default browser. Remote PWAs stay on their own device, never the server's desktop. */
export async function openExternal(href: string) {
  if (usesHostBrowser()) {
    try {
      await api.openExternal(externalUrl(href))
      return
    } catch (error) {
      console.warn('Could not open link in the host browser; opening a tab instead', error)
    }
  }
  window.open(href, '_blank', 'noreferrer')
}

export function externalAnchorClick(event: MouseEvent) {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey ||
    !usesHostBrowser()
  )
    return
  const anchor = event
    .composedPath()
    .find((node): node is HTMLAnchorElement => node instanceof HTMLAnchorElement)
  if (!anchor || anchor.target !== '_blank' || anchor.hasAttribute('download')) return
  try {
    externalUrl(anchor.href)
  } catch {
    return
  }
  event.preventDefault()
  void openExternal(anchor.href)
}
