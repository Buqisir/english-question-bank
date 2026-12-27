import { AsyncResource } from 'node:async_hooks'
import { runNamed } from '../observability.mjs'

export function defineRoute(method, pattern, handle, options = {}) {
  if (typeof method !== 'string' || !method) {
    throw new TypeError('defineRoute method must be a non-empty string')
  }
  if (!(pattern instanceof RegExp)) {
    throw new TypeError('defineRoute pattern must be a RegExp')
  }
  if (typeof handle !== 'function') {
    throw new TypeError('defineRoute handle must be a function')
  }

  // `requires` (ADR-0030): an optional capability key, checked by the caller's
  // beforeHandle hook like ownerOnly. The router only carries the string.
  const requires = options.requires ?? null
  if (requires !== null && (typeof requires !== 'string' || !requires)) {
    throw new TypeError('defineRoute requires must be a non-empty string')
  }

  // `canonicalTargets` (BUB-554): an optional function of the matched input that
  // names the canonical papers the handler will open, for the caller's
  // beforeHandle hook to prepare off the main thread. The router only carries it.
  const canonicalTargets = options.canonicalTargets ?? null
  if (canonicalTargets !== null && typeof canonicalTargets !== 'function') {
    throw new TypeError('defineRoute canonicalTargets must be a function')
  }

  // `longJob` (BUB-677): an optional kind name for work a restart must not cut off,
  // registered (or refused) by the caller. The router only carries the string.
  const longJob = options.longJob ?? null
  if (longJob !== null && (typeof longJob !== 'string' || !longJob)) {
    throw new TypeError('defineRoute longJob must be a non-empty string')
  }

  return Object.freeze({ method, pattern, handle, ownerOnly: Boolean(options.ownerOnly), requires, canonicalTargets, longJob })
}

// Generic pre-handle hook (docs/cuts/m0-3-role-gate/plan.md 1a, PM revision
// 2026-07-03): router/index.mjs stays a pure dispatch skeleton with no baked-in
// policy — `beforeHandle` is an optional caller-supplied callback, run after a
// route match and before `handle` (and before the request body is read, so a
// short-circuit never pays body-parse cost or lets the request trigger side
// effects). If it returns truthy, the request is considered already handled and
// `runRoutes` returns true without calling `handle`. The one caller (api.mjs)
// uses this hook for the owner/member route gate; router/index.mjs itself has no
// opinion on what `beforeHandle` checks.
//
// `onMatch` (BUB-323) is likewise optional and policy-free: it is told which
// route matched, before `beforeHandle`, so the caller can log the route.
export async function runRoutes(routes, { request, response, url, context }, { beforeHandle, onMatch } = {}) {
  for (const route of routes) {
    if (request.method !== route.method) {
      continue
    }

    const match = url.pathname.match(route.pattern)
    if (!match) {
      continue
    }

    if (onMatch) onMatch(route)

    if (beforeHandle && (await beforeHandle(route, { request, response, url, match, context }))) {
      return true
    }

    await route.handle({ request, response, url, match, context })
    return true
  }

  return false
}

export function readJsonRouteBody(request, { maxBytes = 1_000_000, requireBody = false } = {}) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let bytes = 0

    request.on('data', (chunk) => {
      bytes += chunk.length
      chunks.push(chunk)
      if (bytes > maxBytes) {
        request.destroy()
        reject(new Error('Request body too large'))
      }
    })

    // Bound, so that a slow parse is logged with the request it belongs to.
    request.on('end', AsyncResource.bind(() => {
      try {
        const body = chunks.length ? Buffer.concat(chunks).toString('utf8') : ''
        if (!body && !requireBody) resolve({})
        else resolve(runNamed('request:parse-json', () => JSON.parse(body)))
      } catch {
        reject(new Error('Invalid JSON body'))
      }
    }))

    request.on('error', reject)
  })
}
