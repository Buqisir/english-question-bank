import { defineRoute } from '../router/index.mjs'

export function createPaperCanonicalConsumerRoutes() {
  return [
    defineRoute(
      'GET',
      /^\/api\/paper-canonical\/consumption$/,
      async ({ response, url, context }) => {
        const paperId = url.searchParams.get('paperId')?.trim()
        if (!paperId) {
          context.sendJson(response, 400, { error: 'paperId is required' })
          return
        }
        try {
          const input = { paperId, consumerId: 'screen' }
          const consumption = context.withReadablePaperGroupWorkset
            ? context.withReadablePaperGroupWorkset(input, ({ consumption: result }) => result)
            : context.loadCanonicalConsumption(input)
          context.sendJson(response, 200, consumption)
        } catch (error) {
          context.sendJson(response, error.status === 503 ? 503 : error.code === 'PUBLICATION_NOT_FOUND' ? 404 : 409, {
            error: error instanceof Error ? error.message : String(error),
            code: error?.code || 'CANONICAL_CONSUMPTION_REJECTED',
            diagnostics: error?.diagnostics || [],
          })
        }
      },
    ),
  ]
}
