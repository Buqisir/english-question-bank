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
          const load = () => context.withReadablePaperGroupWorkset
            ? context.withReadablePaperGroupWorkset(input, ({ consumption: result }) => result)
            : context.loadCanonicalConsumption(input)
          // BUB-503: a cold paper is validated off the serving thread first.
          const consumption = context.withPreparedCanonicalConsumption
            ? await context.withPreparedCanonicalConsumption(input, load)
            : load()
          // 省流量音轨（F2）：只在回给前端时加 renditions，不改缓存里的 consumption、不进摘要。
          const listeningAudio = consumption?.listeningAudio && context.listeningRenditionStore?.decorate(consumption.listeningAudio)
          context.sendJson(response, 200, listeningAudio && listeningAudio !== consumption.listeningAudio
            ? { ...consumption, listeningAudio }
            : consumption)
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
