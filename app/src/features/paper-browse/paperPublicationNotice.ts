const eventName = 'eqb:paper-publication-change'

function openChannel() {
  try { return new BroadcastChannel(eventName) }
  catch { return null }
}

export function onPaperPublicationChange(listener: (paperId: string) => void) {
  const local = (event: Event) => listener((event as CustomEvent<string>).detail)
  window.addEventListener(eventName, local)
  const channel = openChannel()
  channel?.addEventListener('message', ({ data }) => {
    if (typeof data === 'string') listener(data)
  })
  return () => {
    window.removeEventListener(eventName, local)
    channel?.close()
  }
}

export function notifyPaperPublicationChange(paperId: string) {
  window.dispatchEvent(new CustomEvent(eventName, { detail: paperId }))
  const channel = openChannel()
  channel?.postMessage(paperId)
  channel?.close()
}
