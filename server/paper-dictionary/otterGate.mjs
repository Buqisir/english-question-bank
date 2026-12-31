// BUB-491: request gate for the routes that need the otter dictionary while it loads in the background.
// Kept apart from api.mjs so the rule (which requests wait, which get 503) has its own test.

// Paper-dictionary routes all read the dictionary. Notebook and dictation routes only need it to resolve a new
// word (POST); their reads, deletes and audio work without it.
const DICTIONARY_ROUTE = /^\/api\/paper-dictionary(?:\/|$)/
const DICTIONARY_WRITE_ROUTE = /^\/api\/(?:vocabulary-notebook|listening-dictations)(?:\/|$)/

export function otterGated(method, pathname) {
  return DICTIONARY_ROUTE.test(pathname) || (method === 'POST' && DICTIONARY_WRITE_ROUTE.test(pathname))
}

/**
 * Null when the request may go on; otherwise the 503 answer to send. A load in progress is awaited up to waitMs;
 * a failed load answers at once (the runtime retries it on its own timer).
 */
export async function otterGateAnswer(runtime, method, pathname, waitMs) {
  if (!otterGated(method, pathname)) return null
  const status = await runtime.whenOtterReady(waitMs)
  if (status === 'loading') return { error: '词典还在加载，请稍后重试', code: 'DICTIONARY_LOADING', retryable: true }
  if (status === 'failed') return { error: '词典暂时不可用，请稍后重试', code: 'DICTIONARY_UNAVAILABLE', retryable: true }
  return null
}
