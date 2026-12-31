// Benchmark-only browser instrumentation. Serve the same static script in
// every measured document; its native call sites are part of the evidence.
function installPaperOpenOrder() {
  'use strict'
  if (window !== window.top) return
  if (location.pathname !== '/__bench-accounting' && new URLSearchParams(location.search).get('view') !== 'browse') return
  const nativeFetch = window.fetch
  const nativeSend = XMLHttpRequest.prototype.send
  const apply = Reflect.apply
  const token = crypto.randomUUID()
  let sequence = 0
  let phase = 'before'
  let selector
  let mode
  let intent = null
  let click = null
  let visible = null
  let issue = null
  let button = null

  function fetchBefore() { return apply(nativeFetch, this, arguments) }
  function fetchPrefetch() { return apply(nativeFetch, this, arguments) }
  function fetchClick() { return apply(nativeFetch, this, arguments) }
  function fetchAfter() { return apply(nativeFetch, this, arguments) }
  function sendBefore() { return apply(nativeSend, this, arguments) }
  function sendPrefetch() { return apply(nativeSend, this, arguments) }
  function sendClick() { return apply(nativeSend, this, arguments) }
  function sendAfter() { return apply(nativeSend, this, arguments) }

  const fetchers = { before: fetchBefore, prefetch: fetchPrefetch, click: fetchClick, after: fetchAfter }
  const senders = { before: sendBefore, prefetch: sendPrefetch, click: sendClick, after: sendAfter }
  const wrapped = {
    fetch() { return apply(fetchers[phase], this, arguments) },
    send() { return apply(senders[phase], this, arguments) },
  }
  window.fetch = wrapped.fetch
  XMLHttpRequest.prototype.send = wrapped.send

  function record(event) {
    if (!selector || visible !== null) return
    const target = event.composedPath().find(node => node instanceof Element && node.matches(selector))
    if (!target || (button && target !== button)) return
    if (event.type === 'click') {
      button = target
      if (click !== null) { issue = 'multiple target clicks before visible'; return }
      click = ++sequence
      if (mode === 'click') intent = click
      else if (intent === null) issue = 'target click without its preceding intent event'
      phase = 'click'
    } else if (intent === null && click === null && !(event.relatedTarget instanceof Node && target.contains(event.relatedTarget))) {
      button = target
      intent = ++sequence
      phase = 'prefetch'
    }
  }

  for (const type of ['pointerenter', 'pointerover', 'focus', 'focusin', 'click']) {
    window.addEventListener(type, event => {
      if (type === 'click' || (mode === 'hover' && type.startsWith('pointer'))
          || (mode === 'focus' && type.startsWith('focus'))) record(event)
    }, { capture: true, passive: true })
  }

  window.__eqbPaperOpenOrder = {
    arm(targetSelector, intentMode) {
      if (selector) throw new Error('paper order is already armed in this document')
      selector = targetSelector
      mode = intentMode
      return token
    },
    markVisible() {
      if (!selector || visible !== null) return
      visible = ++sequence
      phase = 'after'
    },
    snapshot() { return { token, mode, intent, click, visible, issue } },
  }
  window.__eqbPaperOrderDocument(token)
}

const sourceUrl = 'eqb-bench-paper-open-order.js'
export const paperOrderSource = `(${installPaperOpenOrder})();\n//# sourceURL=${sourceUrl}`
const callSites = new Map()
for (const [line, text] of paperOrderSource.split('\n').entries()) {
  const match = text.match(/^\s*function (fetch|send)(Before|Prefetch|Click|After)\(\) \{ return apply\(/)
  if (match) callSites.set(line, { name: match[1] + match[2], phase: match[2].toLowerCase(), type: match[1] === 'fetch' ? 'Fetch' : 'XHR' })
}

export function identifyPaperOrder(request, scripts, documents) {
  if (request.hop !== 0 || !request.frameId || !request.loaderId) return undefined
  const frame = request.initiator?.stack?.[0]
  if (!frame) return undefined
  const site = callSites.get(frame.lineNumber)
  const script = scripts.get(String(frame.scriptId))
  if (!site || !script || site.type !== request.type || frame.functionName !== site.name) return undefined
  const document = documents.get(script.executionContextId)
  if (document?.frameId !== request.frameId || document.loaderId !== request.loaderId) return undefined
  return { token: document.token, phase: site.phase }
}

export class TargetDocumentChangedError extends Error {}

export async function installPaperOrderObserver(cdp) {
  const contexts = new Map()
  const frameLoaders = new Map()
  const documents = new Map()
  const scripts = new Map()
  const checked = new Set()
  const candidates = new Map()
  let topDocumentRevision = 0
  cdp.on('Page.frameNavigated', ({ frame }) => {
    if (!frame.parentId && frameLoaders.get(frame.id) !== frame.loaderId) topDocumentRevision++
    frameLoaders.set(frame.id, frame.loaderId)
  })
  cdp.on('Runtime.executionContextCreated', ({ context }) => {
    if (context.auxData?.isDefault) contexts.set(context.id, context.auxData.frameId)
  })
  cdp.on('Runtime.bindingCalled', ({ name, payload, executionContextId }) => {
    if (name !== '__eqbPaperOrderDocument') return
    const frameId = contexts.get(executionContextId)
    const loaderId = frameLoaders.get(frameId)
    if (frameId) documents.set(executionContextId, { token: payload, frameId, loaderId })
  })
  cdp.on('Debugger.scriptParsed', script => {
    if (script.url === sourceUrl) candidates.set(script.scriptId, script)
  })
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('Runtime.addBinding', { name: '__eqbPaperOrderDocument' })
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: paperOrderSource })
  let debugging = false
  async function topFrame() {
    const { frameTree: { frame } } = await cdp.send('Page.getFrameTree')
    return frame
  }
  function assertObservedDocument({ frameId, loaderId, revision }) {
    if (revision !== topDocumentRevision || (frameLoaders.has(frameId) && frameLoaders.get(frameId) !== loaderId)) {
      throw new TargetDocumentChangedError('Target document changed after preparing paper ordering')
    }
  }
  async function assertDocument(identity) {
    assertObservedDocument(identity)
    const frame = await topFrame()
    if (frame.id !== identity.frameId || frame.loaderId !== identity.loaderId) {
      throw new TargetDocumentChangedError('Target document changed after preparing paper ordering')
    }
    assertObservedDocument(identity)
  }
  return {
    async arm(page, selector, mode) {
      if (!debugging) {
        await cdp.send('Debugger.enable')
        debugging = true
      }
      const before = await topFrame()
      const revision = topDocumentRevision
      const token = await page.evaluate(({ selector, mode }) => window.__eqbPaperOpenOrder.arm(selector, mode), { selector, mode })
      const after = await topFrame()
      const document = [...documents.values()].find(entry => entry.token === token)
      if (before.id !== after.id || before.loaderId !== after.loaderId || revision !== topDocumentRevision) {
        throw new TargetDocumentChangedError('Target document changed while preparing paper ordering')
      }
      const identity = { token, frameId: after.id, loaderId: after.loaderId, revision }
      if (!document || document.frameId !== after.id) {
        return { ...identity, bindingIssue: 'cannot bind target arm to its CDP document' }
      }
      document.loaderId = after.loaderId
      return identity
    },
    assertObservedDocument,
    assertDocument,
    async collect(page, events, identity) {
      assertObservedDocument(identity)
      const { token } = identity
      let snapshot
      try {
        snapshot = await page.evaluate(() => window.__eqbPaperOpenOrder?.snapshot())
      } catch (error) {
        // Evaluation can fail while the default context is being replaced.
        await assertDocument(identity)
        throw error
      }
      if (snapshot?.token && snapshot.token !== token) {
        throw new TargetDocumentChangedError('Target document changed while collecting paper ordering')
      }
      if (!snapshot) await assertDocument(identity)
      if (!snapshot || snapshot.issue || !snapshot.intent || !snapshot.click || !snapshot.visible) {
        throw new Error(`Unresolved paper opening network: ${snapshot?.issue ?? 'missing target events'}`)
      }
      if (![...documents.values()].some(document => document.token === token)) {
        throw new Error('Unresolved paper opening network: missing CDP identity for target document')
      }
      for (const [id, script] of candidates) {
        if (checked.has(id)) continue
        try {
          const { scriptSource } = await cdp.send('Debugger.getScriptSource', { scriptId: id })
          if (scriptSource === paperOrderSource) scripts.set(id, script)
        } catch {
          // A script that Chromium can no longer identify cannot certify a hop.
        }
        checked.add(id)
      }
      assertObservedDocument(identity)
      return events.map(request => ({ ...request, order: identifyPaperOrder(request, scripts, documents) }))
    },
  }
}
