// BUB-495: opening a draft validates each source paper's canonical publication.
// The detail, current-draft and edit routes prepare those papers off the serving thread
// first (print_pdf), and an open never fails because preparing did.
// BUB-554: routes on one draft declare its sources (canonicalTargets), prepared by
// the server's beforeHandle hook before the handler; `dispatch` below does the same.
import assert from 'node:assert/strict'
import test from 'node:test'
import { createDraftPaperRoutes } from './draftPaperRoutes.mjs'
import { prepareRouteCanonicalTargets } from '../paper-canonical/routeCanonicalTargets.mjs'

const routes = createDraftPaperRoutes()
const route = (method, path) => {
  const found = routes.find(item => item.method === method && item.pattern.test(path))
  return { found: { ...found, handle: input => dispatch(found, input) }, match: path.match(found.pattern) }
}
async function dispatch(found, input) {
  await prepareRouteCanonicalTargets(found, input)
  return found.handle(input)
}

function contextFor({ sourceIds = ['paper-a', 'paper-b'], listThrows = false } = {}) {
  const events = []
  const db = () => ({ close() {} })
  const context = {
    // The server's version prepares { paperId, consumerId } targets; recorded in the same shape.
    prepareCanonicalTargets: targets => context.prepareCanonicalPapers(targets.map(target => target.paperId), targets[0].consumerId),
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
  return context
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

test('an invalid version type still answers 400', async () => {
  const context = contextFor()
  const { found, match } = route('GET', '/api/draft-papers/draft-1')
  await found.handle({ response: {}, url: new URL('http://x/api/draft-papers/draft-1?versionType=bogus'), match, context })
  assert.deepEqual(context.events.map(event => event[0]), ['list', 'prepare', 'send'])
  assert.equal(context.events.at(-1)[1], 400)
})

test('pagination, print-html and print-pdf prepare the draft\'s sources too (BUB-554)', async () => {
  for (const [method, path] of [
    ['GET', '/api/draft-papers/draft-1/pagination'],
    ['GET', '/api/draft-papers/draft-1/print-html'],
    ['POST', '/api/draft-papers/draft-1/print-pdf'],
  ]) {
    const context = contextFor()
    const { found, match } = route(method, path)
    const targets = await found.canonicalTargets({ match, context })
    assert.deepEqual(targets, [{ paperId: 'paper-a', consumerId: 'print_pdf' }, { paperId: 'paper-b', consumerId: 'print_pdf' }], path)
  }
})

test('every draft edit prepares the draft\'s source papers before the synchronous edit', async () => {
  const edits = [
    ['PATCH', '/api/draft-papers/draft-1', 'updateDraftPaper'],
    ['POST', '/api/draft-papers/draft-1/items', 'insertDraftPaperItem'],
    ['POST', '/api/draft-papers/draft-1/items/restore', 'restoreDraftPaperItem'],
    ['POST', '/api/draft-papers/draft-1/items/remove', 'removeDraftPaperItems'],
    ['POST', '/api/draft-papers/draft-1/items/item-1/replace', 'replaceDraftPaperItem'],
    ['PATCH', '/api/draft-papers/draft-1/items/item-1', 'patchDraftPaperItem'],
    ['DELETE', '/api/draft-papers/draft-1/items/item-1', 'deleteDraftPaperItem', { body: false }],
    ['POST', '/api/draft-papers/draft-1/copy', 'copyDraftPaper', { body: false }],
  ]
  for (const [method, path, storeMethod, { body = true } = {}] of edits) {
    const context = contextFor()
    context.readJsonBody = async () => { context.events.push(['body']); return { groupId: 'g-1' } }
    context.draftPaperStore[storeMethod] = (_userId, id) => { context.events.push(['edit', id]); return { id, items: [] } }
    const { found, match } = route(method, path)
    await found.handle({ request: {}, response: {}, match, context })
    // The draft's sources are prepared before the body is read (beforeHandle).
    assert.deepEqual(context.events.map(event => event[0]), ['list', 'prepare', ...(body ? ['body'] : []), 'edit', 'send'], `${method} ${path}`)
    const events = context.events.filter(event => event[0] !== 'body')
    assert.deepEqual(events[0], ['list', 'user-1', 'draft-1'])
    assert.deepEqual(events[1], ['prepare', ['paper-a', 'paper-b'], 'print_pdf'])
  }
})

test('an edit still runs when listing its source papers fails', async () => {
  const context = contextFor({ listThrows: true })
  context.readJsonBody = async () => ({ title: 'x' })
  context.draftPaperStore.updateDraftPaper = (_userId, id) => { context.events.push(['edit', id]); return { id, items: [] } }
  const { found, match } = route('PATCH', '/api/draft-papers/draft-1')
  await found.handle({ request: {}, response: {}, match, context })
  assert.deepEqual(context.events.map(event => event[0]), ['edit', 'send'])
})

// The edit validates every source paper plus the added group's paper synchronously; a paper
// the worker did not prepare first counts as a cold validation on the serving thread.
function coldCountingContext() {
  const context = contextFor()
  const warm = new Set()
  context.coldValidations = []
  context.prepareCanonicalPapers = async (paperIds) => { for (const paperId of paperIds) warm.add(paperId) }
  context.draftPaperStore.groupCanonicalSourcePaperIds = groupId => (groupId === 'g-cold' ? ['paper-cold'] : [])
  const editOpens = papers => { for (const paperId of papers) if (!warm.has(paperId)) context.coldValidations.push(paperId) }
  for (const name of ['insertDraftPaperItem', 'restoreDraftPaperItem', 'replaceDraftPaperItem']) {
    context.draftPaperStore[name] = (_userId, id) => { editOpens(['paper-a', 'paper-b', 'paper-cold']); return { id, items: [] } }
  }
  context.draftPaperStore.addGroupToCurrentDraftPaper = () => {
    editOpens(['paper-a', 'paper-b', 'paper-cold'])
    return { draftPaper: { id: 'current', items: [] }, addedItemId: 'x' }
  }
  context.draftPaperStore.addGroupsToCurrentDraftPaper = () => {
    editOpens(['paper-a', 'paper-b', 'paper-cold'])
    return { draftPaper: { id: 'current', items: [] }, added: [], skippedGroupIds: [] }
  }
  return context
}

test('adding a group from a cold paper validates nothing cold on the serving thread', async () => {
  const adds = [
    ['POST', '/api/draft-papers/draft-1/items', { groupId: 'g-cold' }],
    ['POST', '/api/draft-papers/draft-1/items/restore', { groupId: 'g-cold' }],
    ['POST', '/api/draft-papers/draft-1/items/item-1/replace', { targetGroupId: 'g-cold' }],
    ['POST', '/api/draft-papers/current/items', { groupId: 'g-cold' }],
    ['POST', '/api/draft-papers/current/items/batch', { groupIds: ['g-warm', 'g-cold'] }],
  ]
  for (const [method, path, body] of adds) {
    const context = coldCountingContext()
    context.readJsonBody = async () => body
    const { found, match } = route(method, path)
    await found.handle({ request: {}, response: {}, match, context })
    assert.deepEqual(context.coldValidations, [], `${method} ${path}`)
    assert.ok(context.events.some(event => event[0] === 'send' && event[1] < 300), `${method} ${path} answers`)
  }
})

test('a failing group lookup still prepares the draft\'s own sources', async () => {
  const context = coldCountingContext()
  context.draftPaperStore.groupCanonicalSourcePaperIds = () => { throw new Error('bank unavailable') }
  context.readJsonBody = async () => ({ groupId: 'g-cold' })
  const { found, match } = route('POST', '/api/draft-papers/draft-1/items')
  await found.handle({ request: {}, response: {}, match, context })
  assert.deepEqual(context.coldValidations, ['paper-cold'])
})

test('a malformed draft id answers as before: the edit route reports it, nothing throws', async () => {
  for (const [method, path, storeMethod] of [
    ['PATCH', '/api/draft-papers/%E0', 'updateDraftPaper'],
    ['POST', '/api/draft-papers/%E0/items', 'insertDraftPaperItem'],
    ['POST', '/api/draft-papers/%E0/items/restore', 'restoreDraftPaperItem'],
    ['POST', '/api/draft-papers/%E0/items/x/replace', 'replaceDraftPaperItem'],
    ['PATCH', '/api/draft-papers/%E0/items/x', 'patchDraftPaperItem'],
    ['DELETE', '/api/draft-papers/%E0/items/x', 'deleteDraftPaperItem'],
    ['POST', '/api/draft-papers/%E0/copy', 'copyDraftPaper'],
  ]) {
    const context = contextFor()
    context.readJsonBody = async () => ({})
    context.draftPaperStore[storeMethod] = () => { throw new Error('unreachable') }
    const { found, match } = route(method, path)
    await found.handle({ request: {}, response: {}, match, context })
    const sends = context.events.filter(event => event[0] === 'send')
    assert.equal(sends.length, 1, `${method} ${path}`)
    assert.equal(sends[0][1], 400, `${method} ${path}`)
    assert.ok(!context.events.some(event => event[0] === 'prepare'), `${method} ${path}`)
  }
})

test('a failing prepare never stops the edit', async () => {
  const context = contextFor()
  context.readJsonBody = async () => ({ title: 'x' })
  context.prepareCanonicalPapers = async () => { throw new Error('bank busy') }
  context.draftPaperStore.updateDraftPaper = (_userId, id) => { context.events.push(['edit', id]); return { id, items: [] } }
  const { found, match } = route('PATCH', '/api/draft-papers/draft-1')
  await found.handle({ request: {}, response: {}, match, context })
  assert.deepEqual(context.events.map(event => event[0]), ['list', 'edit', 'send'])
  assert.equal(context.events.at(-1)[1], 200)
})

// BUB-326: the page asks for a paper to be prepared before its groups are added.
test('prepare-paper answers without waiting, and never queues behind other work', async () => {
  const ask = async (body, { busy = false, prepare } = {}) => {
    const context = contextFor()
    context.readJsonBody = async () => body
    context.canonicalPreparationBusy = () => busy
    if (prepare) context.prepareCanonicalPapers = prepare(context)
    const { found, match } = route('POST', '/api/draft-papers/prepare-paper')
    await found.handle({ request: {}, response: {}, match, context })
    return context.events
  }
  const never = context => paperIds => { context.events.push(['prepare', paperIds]); return new Promise(() => {}) }
  assert.deepEqual(await ask({ paperId: 'paper-a' }, { prepare: never }), [['prepare', ['paper-a']], ['send', 202, { status: 'started' }]])
  assert.deepEqual(await ask({ paperId: 'paper-a' }, { busy: true }), [['send', 200, { status: 'busy' }]])
  for (const body of [null, {}, { paperId: 7 }, { paperId: 'x'.repeat(129) }]) {
    const events = await ask(body)
    assert.deepEqual(events.map(event => event.slice(0, 2)), [['send', 400]], JSON.stringify(body))
  }
  const failing = () => async () => { throw new Error('worker gone') }
  assert.deepEqual(await ask({ paperId: 'paper-a' }, { prepare: failing }), [['send', 202, { status: 'started' }]])
})
