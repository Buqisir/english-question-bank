// BUB-554: a route that opens canonical papers names them with defineRoute's
// `canonicalTargets` option: a function of the matched input ({ request, url,
// match, context }) returning [{ paperId, consumerId, version?, includeSource? }].
// The server's beforeHandle hook prepares them in the canonical validation worker
// (context.prepareCanonicalTargets) before the handler runs, so the handler's
// synchronous open hits the validation cache instead of validating a cold paper on
// the main thread (2026-12-21: the answer sheet stalled the server 3045 ms).
// A target list that fails or a prepare that fails only costs the head start:
// the handler validates as before. A route whose papers are known only from the
// request body prepares them itself after reading it (see
// scripts/verify-route-canonical-targets.mjs for the static check).

export async function prepareRouteCanonicalTargets(route, input) {
  const prepare = input?.context?.prepareCanonicalTargets
  if (!route?.canonicalTargets || typeof prepare !== 'function') return
  let targets
  try {
    targets = await route.canonicalTargets(input)
  } catch {
    return
  }
  if (!Array.isArray(targets) || !targets.length) return
  try {
    await prepare(targets)
  } catch {
    // Preparing is only a head start.
  }
}

// The common shape: the paper id is a path segment (decoded), the version an
// optional ?version=vN. A bad encoding names nothing (the handler answers it).
export function pathPaperTarget({ match, url }, { group = 1, consumerId = 'screen', includeSource = false } = {}) {
  let paperId
  try {
    paperId = decodeURIComponent(match?.[group] ?? '')
  } catch {
    return []
  }
  if (!paperId) return []
  const version = url?.searchParams?.get('version') || null
  return [{ paperId, consumerId, ...(version ? { version } : {}), ...(includeSource ? { includeSource } : {}) }]
}

// A handler whose papers are known only after it reads the body prepares them
// itself, the same way the server does for canonicalTargets. Never throws.
export async function prepareBodyCanonicalTargets(context, targets) {
  if (typeof context?.prepareCanonicalTargets !== 'function' || !targets?.length) return
  try {
    await context.prepareCanonicalTargets(targets)
  } catch {
    // Preparing is only a head start.
  }
}
