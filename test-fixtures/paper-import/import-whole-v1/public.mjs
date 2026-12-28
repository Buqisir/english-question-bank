// What the public website answers once a revision is published: read from the revision the import uploaded and from
// what the import sent beside it, so something the import leaves out is missing here as it would be online.
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { readJsonRouteBody } from '../../../server/router/index.mjs'
import { buildNck1ReviewProjection } from '../../../server/import-review/revisionProjection.mjs'
import { buildPhraseProfiles } from '../../../shared/search-phrases/searchPhrases.mjs'
import { buildPaperProfiles, EMBEDDING_VERSION } from '../../../shared/similar/profile.mjs'
import { LISTENING_EMBEDDING_VERSION, listeningProfileHash, listeningProfileText } from '../../../shared/similar/listeningProfile.mjs'
import { openSite } from './site.mjs'
import { SECRETS } from './workshop.mjs'

const read = file => JSON.parse(readFileSync(file, 'utf8'))

async function bytes(request) {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  return Buffer.concat(chunks)
}

/**
 * The public website, which the import reaches as PUBLIC_SITE (`shop.goPublic`).
 * @returns the site with `received` (what the import sent beside the revision) and `published` ({ revisionId, versionName })
 */
export async function openPublicSite({ paperId, directory, port = 0 }) {
  const received = { vectors: {}, topics: {}, phrases: {}, speech: null, labels: null, renditions: {}, cards: null }
  const passwords = { 'droid-import': SECRETS.QUESTION_BANK_IMPORT_OPS_AGENT_PASSWORD, 'agent-cloud': SECRETS.EQBANK_AGENT_CLOUD_PASSWORD }
  const site = await openSite({ directory, port, password: username => passwords[username], answer,
    promotionService: { promoteAgentSoft: async (id, revisionId) => {
      const status = site.published?.revisionId === revisionId ? 'idempotent' : 'published'
      site.published = { revisionId, versionName: 'v1' }
      return { status, operationId: 'synthetic-operation', promotion: { targetVisibility: 'staff', versionName: 'v1' } }
    } } })
  Object.assign(site, { received, published: null })

  let opened = null
  const online = () => {
    const { revisionId } = site.published
    if (opened?.revisionId === revisionId) return opened
    const folder = site.files(revisionId)
    const { consumption, paperAsset } = buildNck1ReviewProjection(folder, { requireAnalyses: true })
    const analysis = file => { const found = path.join(folder, 'sealed-publication/compatibility/analyses', file); return existsSync(found) ? read(found) : null }
    const playback = read(path.join(folder, 'sealed-publication/listening/playback-ui-v1.json'))
    opened = { revisionId, folder, consumption, paperAsset, analysis, products: read(path.join(folder, 'products/manifest-v1.json')).files.map(file => path.basename(file.path, '.pdf')), groups: read(path.join(folder, 'sealed-publication/compatibility/paper-asset.json')).content.groups,
      audio: { url: `/paper-assets/${paperId}/versions/v1/listening/playback.mp3`, sha256: playback.playbackAudioSha256, segments: playback.segments } }
    return opened
  }
  const topicItems = () => Object.entries(online().analysis('listening-analysis-v1.json')?.materials ?? {}).flatMap(([segmentId, material]) => {
    const profileText = listeningProfileText(material)
    const profileHash = profileText && listeningProfileHash(profileText)
    return !profileText || received.topics[segmentId]?.profileHash === profileHash ? [] : [{ paperId, groupId: segmentId, segmentId, profileText, profileHash, reason: 'missing' }]
  })
  // The groups whose text, as published, has nothing stored for it yet.
  const pending = (build, stored) => {
    const at = name => read(path.join(online().folder, name))
    return [...build({ paragraphSummaries: at('paragraph-summaries-v1.json'), publicSearchMetadata: at('public-search-metadata-v1.json') })]
      .filter(([groupId, { profileHash }]) => stored[groupId]?.profileHash !== profileHash).map(([groupId, profile]) => ({ paperId, groupId, reason: 'missing', ...profile }))
  }

  async function answer({ request, url, session }) {
    const { pathname, searchParams } = url
    const { method } = request
    const [, kind, id, rendition] = /^\/api\/(similar-vectors|search-phrases|listening-connected-speech|listening-rec-labels|listening-renditions|reading-cards)\/([\w-]+)(?:\/(\w+))?$/u.exec(pathname) ?? []
    if (kind && method === 'PUT') {
      if (id !== paperId || !session) return [403, { error: 'forbidden' }]
      if (kind === 'listening-renditions') {
        const track = await bytes(request)
        received.renditions[rendition] = track.length
        return [200, { byteLength: track.length, playbackSha256: online().audio.sha256 }]
      }
      const body = await readJsonRouteBody(request, { maxBytes: 20_000_000 })
      if (kind === 'similar-vectors') {
        Object.assign(searchParams.get('kind') === 'listening' ? received.topics : received.vectors, body.groups ?? body.materials)
        return [200, { groups: Object.keys(body.groups ?? {}).length, embeddingVersion: body.embeddingVersion }]
      }
      if (kind === 'search-phrases') { Object.assign(received.phrases, body.groups); return [200, { groups: Object.keys(received.phrases).length }] }
      if (kind === 'listening-connected-speech') { received.speech = body; return [200, { marks: Object.keys(body.segments).length, labelVersion: body.labelVersion }] }
      if (kind === 'listening-rec-labels') { received.labels = body; return [200, { questions: Object.keys(body.questions).length }] }
      received.cards = { paperId, cards: body.cards, concepts: body.concepts ?? {} }
      return [200, { conceptsChanged: 0 }]
    }
    if (pathname === '/api/reading-cards/papers') return [200, { papers: [], concepts: {} }]
    if (!site.published) return null
    const missing = (kind, wanted, version) => [200, { kind, ...version, total: wanted.length, items: wanted, nextCursor: null }]
    const base = `/paper-assets/${paperId}/versions/v1`
    if (pathname.startsWith(`${base}/analyses/`)) { const found = online().analysis(path.basename(pathname)); return found ? [200, found] : [404, {}] }
    if (pathname.startsWith(`${base}/listening/`)) return [received.renditions[{ 'playback-opus24.webm': 'opus24', 'playback-aac32.m4a': 'aac32' }[path.basename(pathname)]] ? 206 : 404, Buffer.alloc(1)]
    switch (pathname) {
      case '/api/paper-browse/open': {
        const { audio, groups, paperAsset, consumption, revisionId, products } = online()
        return [200, { version: 'v1', publicationDigest: `sha256:${revisionId}`, assetBase: base, asset: { content: { groups }, answerKey: paperAsset.answerKey },
          consumption: { ...consumption, listeningAudio: audio },
          productReview: { status: 'ok', detail: { published: { revisionId }, latest: { id: (await site.store.agentPaperStatusAsync(paperId)).latestRevisionId } } },
          pdfInventory: { status: 'ok', inventory: { editions: products.filter(name => name !== 'analysis'), analysisAvailable: products.includes('analysis') } } }]
      }
      case '/api/paper-canonical/consumption': return [200, online().consumption]
      case `/api/import-agent-reviews/papers/${paperId}/pdf-upgrade-pack`: return [200, { source: { publicationDigest: `sha256:${online().revisionId}` }, pack: null }]
      case `/api/search-phrases/${paperId}`: return [200, { groups: Object.fromEntries(Object.keys(received.phrases).map(id => [id, { status: 'fresh' }])), missing: pending(buildPhraseProfiles, received.phrases).map(({ groupId }) => groupId) }]
      case `/api/reading-cards/${paperId}`: return received.cards ? [200, received.cards] : [404, {}]
      case '/api/similar-vectors/pending': switch (searchParams.get('kind')) {
        case 'listening': return missing('listening', topicItems(), { embeddingVersion: LISTENING_EMBEDDING_VERSION })
        case 'search-phrases': return missing('search-phrases', pending(buildPhraseProfiles, received.phrases))
        default: return missing('passage', pending(buildPaperProfiles, received.vectors), { embeddingVersion: EMBEDDING_VERSION })
      }
      case `/api/paper-dictionary/sense-queue/${paperId}`: return [200, { paper: { versionName: 'v1' }, items: [], nextCursor: null }]
      case '/api/grammar-single-blank/qc-queue': return [200, { paper: { questions: 10, excluded: 0, pending: [] } }]
      case '/api/listening-connected-speech': return [200, { segments: received.speech?.segments ?? {}, dropped: 0 }]
      case `/api/listening-rec-labels/${paperId}`: return [200, { questions: Object.keys(received.labels?.questions ?? {}).length, missing: [] }]
      default: return null
    }
  }
  return site
}
