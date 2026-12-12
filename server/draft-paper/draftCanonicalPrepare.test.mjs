// BUB-495: opening a draft validates each source paper's canonical publication.
// The detail and current-draft routes prepare those papers off the serving thread
// first (print_pdf), and an open never fails because preparing did.
import assert from 'node:assert/strict'
import test from 'node:test'
import { createDraftPaperRoutes } from './draftPaperRoutes.mjs'

const routes = createDraftPaperRoutes()
const route = (method, path) => {
  const found = routes.find(item => item.method === method && item.pattern.test(path))
  return { found, match: path.match(found.pattern) }
}

function contextFor({ sourceIds = ['paper-a', 'paper-b'], listThrows = false } = {}) {
  const events = []
  const db = () => ({ close() {} })
  return {
    events,
    resolveDataUserId: () => 'user-1',
    openUserDatabase: db,
    openDatabase: db,
    sendJson(_response, status, body) { events.push(['send', status, body]) },
    async prepareCanonicalPapers(paperIds, consumerId) { events.push(['prepare', paperIds, consumerId]) },
    draftPaperStore: {
      canonicalSourcePaperIds(_databases, userId, draftId) {
        if (listThrows) throw new Error('bank unavailable')
        events.push(['list', userId, draftId])
        return sourceIds
      },
      currentCanonicalSourcePaperIds(userId) {
        if (listThrows) throw new Error('bank unavailable')
        events.push(['list-current', userId])
        return sourceIds
      },
      openDraftPaper(_databases, _userId, id) { events.push(['open', id]); return { id, items: [] } },
      getOrCreateCurrentDraftPaper() { events.push(['open-current']); return { id: 'current', items: [] } },
    },
  }
}

test('draft detail prepares its source papers before the synchronous open', async () => {
  const context = contextFor()
  const { found, match } = route('GET', '/api/draft-papers/draft-1')
  await found.handle({ response: {}, url: new URL('http://x/api/draft-papers/draft-1'), match, context })
  assert.deepEqual(context.events.map(event => event[0]), ['list', 'prepare', 'open', 'send'])
  assert.deepEqual(context.events[1], ['prepare', ['paper-a', 'paper-b'], 'print_pdf'])
  assert.equal(context.events[3][1], 200)
})

test('the current draft prepares too; the summary read does not', async () => {
  const context = contextFor()
  const { found, match } = route('GET', '/api/draft-papers/current')
  await found.handle({ response: {}, url: new URL('http://x/api/draft-papers/current'), match, context })
  assert.deepEqual(context.events.map(event => event[0]), ['list-current', 'prepare', 'open-current', 'send'])
  const summary = contextFor()
  summary.draftPaperStore.getCurrentDraftPaperSummary = () => ({ id: 'current', count: 0 })
  await found.handle({ response: {}, url: new URL('http://x/api/draft-papers/current?summary=1'), match, context: summary })
  assert.deepEqual(summary.events.map(event => event[0]), ['send'])
})

test('a failure while listing source papers leaves the open to validate as before', async () => {
  const context = contextFor({ listThrows: true })
  const { found, match } = route('GET', '/api/draft-papers/draft-1')
  await found.handle({ response: {}, url: new URL('http://x/api/draft-papers/draft-1'), match, context })
  assert.deepEqual(context.events.map(event => event[0]), ['open', 'send'])
})

test('an invalid version type answers 400 before any preparing', async () => {
  const context = contextFor()
  const { found, match } = route('GET', '/api/draft-papers/draft-1')
  await found.handle({ response: {}, url: new URL('http://x/api/draft-papers/draft-1?versionType=bogus'), match, context })
  assert.deepEqual(context.events.map(event => event[0]), ['send'])
  assert.equal(context.events[0][1], 400)
})
