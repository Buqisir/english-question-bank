import { defineRoute } from '../router/index.mjs'
import { committedAssetPaths } from './visibility.mjs'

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
            ? context.withReadablePaperGroupWorkset(input, ({ consumption, publication }) => ({ consumption,
              audioDir: consumption?.listeningAudio && context.listeningEdges?.enabled
                ? committedAssetPaths(context.paperAssetsDir, paperId, publication, false)?.baseDir : null }))
            : { consumption: context.loadCanonicalConsumption(input) }
          // BUB-503: a cold paper is validated off the serving thread first.
          const { consumption, audioDir } = context.withPreparedCanonicalConsumption
            ? await context.withPreparedCanonicalConsumption(input, load)
            : load()
          // 单段放到哪（BUB-740）、省流量音轨（F2）：都只在回给前端时换，不改缓存里的 consumption、不进摘要。
          const listeningAudio = audioDir ? context.listeningEdges.playedAudio(audioDir, consumption.listeningAudio) : consumption?.listeningAudio
          const decorated = listeningAudio && (context.listeningRenditionStore?.decorate(listeningAudio) ?? listeningAudio)
          // 止点在后台算，算好后刷新要拿到新的。
          response.setHeader('cache-control', 'private, no-store')
          context.sendJson(response, 200, decorated && decorated !== consumption.listeningAudio
            ? { ...consumption, listeningAudio: decorated }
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
