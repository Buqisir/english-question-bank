import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { paperOpenCriticalChain } from './lib/paper-open-critical-chain.mjs'
import { addPaperProbe, assertCompletePaperGroups, captureCrossFontWitnesses, completeCrossFontSource, createPaperScenarioLedger,
  evaluateTargets, includeFontAccess, observeNetwork, openFromList, settleCrossFonts, settleListAccess,
  splitListBusinessAccess as splitBusiness } from './bench-paper-open.mjs'
import { identifyPaperOrder, installPaperOrderObserver, paperOrderSource, TargetDocumentChangedError } from './lib/paper-open-order.mjs'
import { expectedPaperFamilies, matchesPaperFace } from './lib/assert-paper-fonts.mjs'

import { planPaperCensus, ticket32PaperCensus } from './lib/paper-open-census.mjs'

// These fixtures have controlled page phases. Clock values are only receipt
// association diagnostics; production phase evidence always comes from CDP.
const phases = {
  old: 'before', prefetch: 'prefetch', auth: 'click', click: 'click', cache: 'click', after: 'after',
  duplicate: 'prefetch', queued: 'prefetch', 'pre-intent': 'before', failed: 'click',
  'old-failure': 'before', 'pending-competitor': 'click', 'post-visible': 'after',
  'pure-cache': 'click', 'already-received': 'click', 'late-304': 'click',
}
const token = 'fixture-document'
function splitListBusinessAccess(access, events, cursor, origin) {
  return splitBusiness(access, events.map(row => ({
    ...row, order: { token, phase: phases[row.id] },
  })), { ...cursor, token }, origin)
}

const origin = 'https://fixture.local'
const marker = (name, startTime, detail) => ({ name: `eqb-paper-open:${name}`, startTime, detail })
const request = (id, start, cache, wireStatus) => ({
  id, url: `${origin}/${id}`, type: id === 'html' ? 'Document' : 'Fetch',
  wall: start, sent: start / 1000, done: (start + 2) / 1000, cache, wireStatus,
})
const requests = [request('html', 0)]
const edges = [marker('bootstrap-start', 3), marker('bootstrap-ready', 4)]
for (const [prefix, count] of [['network', 4], ['cached', 5]]) {
  for (let index = 1; index <= count; index++) {
    const id = `${prefix}${index}`
    const start = 9 + requests.length * 10
    const cache = prefix === 'cached' && index > 2 ? 'disk' : undefined
    const revalidation = prefix === 'network' && index === 2
    requests.push(request(id, start, revalidation ? 'disk' : cache, revalidation ? 304 : undefined))
    edges.push(marker('request', start - 1, { url: `/${id}`, after: [index === 1 ? '/html' : `/${prefix}${index - 1}`] }))
  }
}
const trace = {
  requests, marks: [...edges, marker('ready-dependencies', 120, { after: ['/network4', '/cached5'] })], timeOrigin: 0,
}
assert.equal(paperOpenCriticalChain(trace).rounds, 5, 'ready selects the heavier network chain, including 304')
assert.equal(paperOpenCriticalChain(trace).chain.at(-1).id, 'network4')
const merged = paperOpenCriticalChain({
  timeOrigin: 0,
  requests: [...requests, request('final', 120)],
  marks: [
    ...edges,
    marker('request', 119, { url: '/final', after: ['/network4', '/cached5'] }),
    marker('ready-dependencies', 125, { after: ['/final'] }),
  ],
})
assert.equal(merged.rounds, 6, 'intermediate merge also selects the heavier network chain')
assert.equal(merged.chain.at(-2).id, 'network4')

const bootstrapRequest = (id, pathname, start, type, initiator, cached = false) => ({
  ...request(id, start, cached ? 'disk' : undefined),
  url: origin + pathname, type, initiator, loaderId: 'view', frameId: 'main',
})
const entryPath = '/assets/index-a.js', appPath = '/assets/App-b.js', authGatePath = '/assets/AuthGate-c.js'
const authPath = '/api/auth/me', cssPath = '/assets/motion-d.css'
const bootstrapRequests = [
  bootstrapRequest('html', '/', 0, 'Document', {}),
  bootstrapRequest('entry', entryPath, 4, 'Script', { type: 'parser' }),
  bootstrapRequest('auth', authPath, 10, 'Fetch', { type: 'script', stack: [{ url: origin + entryPath }] }, true),
  bootstrapRequest('css', cssPath, 12, 'Stylesheet', { type: 'script', stack: [{ url: origin + entryPath }] }),
  bootstrapRequest('app', appPath, 14, 'Script', { type: 'script', url: 'about:client' }),
  bootstrapRequest('auth-gate', authGatePath, 16, 'Script', { type: 'script', url: 'about:client' }),
]
const parallelBootstrap = {
  requests: bootstrapRequests,
  marks: [marker('bootstrap-start', 11), marker('bootstrap-ready', 20),
    marker('ready-dependencies', 22, { after: [authPath] })],
  timeOrigin: 0,
}
const authOnly = paperOpenCriticalChain(parallelBootstrap)
assert.deepEqual(authOnly.chain.map(row => row.id), ['html', 'entry', 'auth'], 'late CSS is not an auth ancestor')
const bootstrap = { entry: entryPath, paths: [appPath, authGatePath, cssPath] }
const withBootstrap = paperOpenCriticalChain({ ...parallelBootstrap, bootstrap })
assert.equal(withBootstrap.rounds, 3, 'uncached imports are independently required even with a cached auth response')
assert.deepEqual(withBootstrap.chain.map(row => row.id), ['html', 'entry', 'app'])
const undeclaredModule = paperOpenCriticalChain({
  ...parallelBootstrap, bootstrap: { ...bootstrap, paths: [appPath, cssPath] },
})
assert.equal(undeclaredModule.rounds, null)
assert.ok(undeclaredModule.unknown.includes(origin + authGatePath))
const missingReceipt = paperOpenCriticalChain({
  ...parallelBootstrap, bootstrap, requests: bootstrapRequests.filter(row => row.id !== 'auth-gate'),
})
assert.equal(missingReceipt.rounds, null)
assert.ok(missingReceipt.unknown.includes(origin + authGatePath))

const openPath = '/api/paper-browse/open'
const coreFont = '/assets/core.woff2', supplement = '/assets/supplement.woff2'
const extraPath = '/assets/runtime-import.js'
const entryStack = { type: 'script', stack: [{ url: origin + entryPath }] }
const withFonts = {
  ...parallelBootstrap, bootstrap,
  requests: [
    ...bootstrapRequests.map(row => row.id === 'auth-gate'
      ? { ...row, wall: 17, sent: 0.017, done: 0.019, initiator: { type: 'script', parentRequestId: 'app' } }
      : row),
    bootstrapRequest('core-font', coreFont, 9, 'Font', entryStack),
    bootstrapRequest('open', openPath, 10, 'Fetch', entryStack),
    bootstrapRequest('supplement', supplement, 25, 'Font', entryStack),
  ],
  marks: [...parallelBootstrap.marks,
    marker('request', 24, { url: supplement, after: [authPath, openPath], afterBootstrap: true }),
    marker('ready-dependencies', 30, { after: [authPath, openPath, coreFont, supplement] })],
}
const fontCausal = paperOpenCriticalChain(withFonts)
const earlyCoreOnly = paperOpenCriticalChain({
  ...withFonts, marks: [...parallelBootstrap.marks, marker('ready-dependencies', 22, { after: [coreFont] })],
})
const unlistedRow = bootstrapRequest('runtime-import', extraPath, 17, 'Script', {
  type: 'script', parentRequestId: 'app', stack: [{ url: origin + appPath }],
})
const unlistedParent = paperOpenCriticalChain({
  ...parallelBootstrap, bootstrap, requests: [...bootstrapRequests, unlistedRow],
})
const explicitlyRequired = paperOpenCriticalChain({
  ...parallelBootstrap, bootstrap, requests: [...bootstrapRequests, unlistedRow],
  marks: [...parallelBootstrap.marks, marker('ready-dependencies', 22, { after: [authPath, extraPath] })],
})
assert.deepEqual({
  supplementalRounds: fontCausal.rounds,
  supplementalChain: fontCausal.chain.map(row => row.id),
  earlyCoreRounds: earlyCoreOnly.rounds,
  unlistedUnknown: unlistedParent.unknown,
  explicitModuleRounds: explicitlyRequired.rounds,
}, {
  supplementalRounds: 5, supplementalChain: ['html', 'entry', 'app', 'auth-gate', 'supplement'],
  earlyCoreRounds: 4, unlistedUnknown: [origin + extraPath], explicitModuleRounds: 4,
})

const business = '/api/paper-browse/open'
const accesses = [
  { id: '1', started: 20, method: 'GET', url: business },
  { id: '2', started: 107, method: 'GET', url: business },
  { id: '3', started: 150, method: 'GET', url: business },
  { id: '4', started: 155, method: 'GET', url: business },
]
const listEvents = [
  { id: 'old', accessId: '1', wall: 20, method: 'GET', url: origin + business },
  { id: 'prefetch', accessId: '2', wall: 95, method: 'GET', url: origin + business, wireStatus: 200 },
  { id: 'auth', wall: 100, method: 'GET', url: origin + '/api/auth/me' },
  { id: 'click', accessId: '3', wall: 105, method: 'GET', url: origin + business, wireStatus: 304, cache: 'disk' },
  { id: 'cache', wall: 106, method: 'GET', url: origin + business, cache: 'memory' },
  { id: 'after', accessId: '4', wall: 115, method: 'GET', url: origin + business },
]
const cursor = { accessStart: 1, eventStart: 1, started: 90 }
const partition = splitListBusinessAccess(accesses, listEvents, cursor, origin, 100, 110)
assert.equal(partition.listBusinessRequests, 2)
assert.deepEqual(partition.prefetchAccess.map(row => row.id), ['2'])
assert.deepEqual(partition.clickAccess.map(row => row.id), ['3'])
assert.throws(() => splitListBusinessAccess(accesses, [...listEvents, {
  id: 'duplicate', accessId: '2', wall: 99, method: 'GET', url: origin + business,
}], cursor, origin, 100, 110), /duplicate wire/)
assert.throws(() => splitListBusinessAccess(accesses, [...listEvents, {
  id: 'queued', wall: 99, method: 'GET', url: origin + business,
}], cursor, origin, 100, 110), /unmatched/)
assert.throws(() => splitListBusinessAccess(accesses, listEvents.map(row => row.id === 'click' ? {
  ...row, accessId: undefined, expectedWire: true, wireObserved: false,
} : row), cursor, origin, 100, 110), /wire response pending/)

const crossIntentAccess = [
  { id: '1', started: 105, method: 'GET', url: business },
  { id: '2', started: 109, method: 'GET', url: business },
]
const crossIntentEvents = [
  { id: 'pre-intent', accessId: '1', wall: 85, method: 'GET', url: origin + business },
  { id: 'click', accessId: '2', wall: 102, method: 'GET', url: origin + business },
]
const crossIntent = { accessStart: 0, eventStart: 1, started: 90 }
assert.equal(splitListBusinessAccess(crossIntentAccess, crossIntentEvents, crossIntent, origin, 100, 110).clickRequests, 1)
const failedRequest = { id: 'failed', wall: 102, failed: { wall: 111 }, method: 'GET', url: origin + business }
const onlyAccess = [crossIntentAccess[1]]
const failureIntent = { ...crossIntent, eventStart: 0 }
assert.equal(splitListBusinessAccess(onlyAccess, [failedRequest], failureIntent, origin, 100, 110).clickAccess[0].matchedBy, 'unique-failure')
for (const competitor of [
  { ...failedRequest, id: 'old-failure', wall: 89 },
  { ...failedRequest, id: 'pending-competitor', wall: 106, failed: undefined },
]) {
  assert.throws(() => splitListBusinessAccess(onlyAccess, [competitor, failedRequest], failureIntent, origin, 100, 110), /unresolved loadingFailed/)
}
assert.throws(() => splitListBusinessAccess(crossIntentAccess, [failedRequest], failureIntent, origin, 100, 110), /2 candidate receipts/)
const postVisibleAccess = [{ ...onlyAccess[0], started: 116 }]
const laterCompetitor = { ...failedRequest, id: 'post-visible', wall: 114, failed: undefined }
assert.throws(() => splitListBusinessAccess(postVisibleAccess, [
  { ...failedRequest, failed: { wall: 120 } }, laterCompetitor,
], failureIntent, origin, 100, 110), /unresolved loadingFailed/)
assert.throws(() => splitListBusinessAccess([], [failedRequest], failureIntent, origin, 100, 110), /0 candidate receipts/)

const cdp = Object.assign(new EventEmitter(), { send: async () => {} })
const { events: wireEvents } = await observeNetwork({ newCDPSession: async () => cdp }, {}, {})
function observedRequest(requestId, wall, fromDiskCache, hasExtraInfo) {
  cdp.emit('Network.requestWillBeSent', {
    requestId, request: { url: origin + business, method: 'GET' }, wallTime: wall / 1000,
    timestamp: wall / 1000, type: 'Fetch', initiator: { type: 'script' },
  })
  cdp.emit('Network.responseReceived', {
    requestId, type: 'Fetch', response: { fromDiskCache, status: 200 }, hasExtraInfo,
  })
}
function wireReceipt(requestId, id, statusCode) {
  cdp.emit('Network.responseReceivedExtraInfo', { requestId, statusCode, headers: { 'x-eqb-bench-access-id': id } })
}
const cutoff = { accessStart: 0, eventStart: 0, started: 90 }
observedRequest('pure-cache', 99, true, false)
assert.equal(splitListBusinessAccess([], wireEvents, cutoff, origin, 100, 110).listBusinessRequests, 0)
observedRequest('already-received', 101, false, true)
wireReceipt('already-received', '1', 200)
observedRequest('late-304', 105, true, true)
const delayedReceipts = [
  { id: '1', started: 103, method: 'GET', url: business },
  { id: '2', started: 113, method: 'GET', url: business },
]
assert.throws(() => splitListBusinessAccess(delayedReceipts, wireEvents, cutoff, origin, 100, 110), /wire response pending.*late-304/)
wireReceipt('late-304', '2', 304)
const both = splitListBusinessAccess(delayedReceipts, wireEvents, cutoff, origin, 100, 110)
assert.deepEqual(both.clickAccess.map(row => row.wireStatus), [200, 304])

// Original raw receipt/timestamp fields from the retained failing Chromium
// logs. Page order below is controlled from the fixture source, not historic
// CDP evidence. Replay without adding that information must remain unresolved.
const originalOrderCases = [
  {
    source: 'bub322-stage2-round5-accounting-7eefe4964.log:7',
    records: [
      ['33', '47967.45', 'same-url', 1796286734095.078, 1796286734116.8381, 200, 'prefetch'],
      ['32', '47967.47', 'after-visible', 1796286734114.8938, 1796286734116.6409, 200, 'after'],
      ['34', '47967.46', 'same-url', 1796286734103.27, 1796286734116.9597, 200, 'click'],
    ],
    expectedPrefetch: 1, expectedClick: 1,
  },
  {
    source: 'bub322-stage2-round5-accounting-448800780.log:9',
    records: [
      ['43', '48367.10', 'revalidate', 1796286796843.293, 1796286796844.3838, 304, 'click'],
      ['42', '48367.11', 'second-business', 1796286796843.3582, 1796286796844.2444, 200, 'click'],
    ],
    expectedPrefetch: 0, expectedClick: 2,
  },
]
for (const { source, records, expectedPrefetch, expectedClick } of originalOrderCases) {
  const raw = records.map(([id, , probe, , started]) => ({ id, method: 'GET', url: business + '?probe=' + probe, started }))
  const requests = records.map(([accessId, id, probe, wall, , wireStatus]) => ({
    id, hop: 0, accessId, method: 'GET', url: origin + business + '?probe=' + probe, wall, wireStatus,
  }))
  assert.throws(() => splitBusiness(raw, requests, { accessStart: 0, eventStart: 0, token }, origin),
    /no page phase/, source)
  const ordered = requests.map((row, index) => ({ ...row, order: { token, phase: records[index][6] } }))
  const result = splitBusiness(raw, ordered, { accessStart: 0, eventStart: 0, token }, origin)
  assert.equal(result.prefetchRequests, expectedPrefetch, source)
  assert.equal(result.clickRequests, expectedClick, source)
}

const scriptLine = paperOrderSource.split('\n').findIndex(line => line.includes('function fetchClick'))
const phaseRequest = {
  type: 'Fetch', hop: 0, frameId: 'frame', loaderId: 'loader',
  initiator: { stack: [{ scriptId: 'script', lineNumber: scriptLine, functionName: 'fetchClick' }] },
}
const scripts = new Map([['script', { executionContextId: 7 }]])
const documents = new Map([[7, { token, frameId: 'frame', loaderId: 'loader' }]])
assert.deepEqual(identifyPaperOrder(phaseRequest, scripts, documents), { token, phase: 'click' })
assert.equal(identifyPaperOrder({ ...phaseRequest, hop: 1 }, scripts, documents), undefined)
assert.equal(identifyPaperOrder({ ...phaseRequest, loaderId: 'other' }, scripts, documents), undefined)
assert.equal(identifyPaperOrder(phaseRequest, new Map(), documents), undefined)

const ancestorOnly = { ...phaseRequest, initiator: { stack: [{ functionName: 'getter' }, ...phaseRequest.initiator.stack] } }
assert.equal(identifyPaperOrder(ancestorOnly, scripts, documents), undefined)
assert.equal(identifyPaperOrder({ ...ancestorOnly, type: 'Ping' }, scripts, documents), undefined)
assert.equal(identifyPaperOrder({ ...phaseRequest, type: 'XHR' }, scripts, documents), undefined)
const sendLine = paperOrderSource.split('\n').findIndex(line => line.includes('function sendClick'))
const xhrHop = { ...phaseRequest, type: 'XHR', initiator: {
  stack: [{ scriptId: 'script', lineNumber: sendLine, functionName: 'sendClick' }],
} }
assert.deepEqual(identifyPaperOrder(xhrHop, scripts, documents), { token, phase: 'click' })
assert.equal(identifyPaperOrder({ ...xhrHop, type: 'Fetch' }, scripts, documents), undefined)

const officialIds = ticket32PaperCensus(fileURLToPath(new URL('../', import.meta.url)))
assert.equal(officialIds.length, 28)
assert(!officialIds.includes('paper-2025-i'))
const seeded = officialIds.slice(1).map(paperId => ({ paperId }))
seeded[0].skipped = 'fixture latest ref mismatch'
seeded.push({ paperId: 'arbitrary-store-paper' })
const official = planPaperCensus(seeded, officialIds)
assert.equal(official.paperIds.length, 28)
assert.deepEqual([...official.unavailable], [
  [officialIds[0], { status: 'missing', error: 'approved census member absent from seed report' }],
  [officialIds[1], { status: 'skipped', error: 'fixture latest ref mismatch' }],
])
const generic = planPaperCensus(seeded)
assert(generic.paperIds.includes('arbitrary-store-paper'))
assert(!generic.paperIds.includes(officialIds[1]))
assert.equal(generic.unavailable.size, 0)

const receipts = [1, 2, 3].map(id => ({ id: String(id), url: business, method: 'GET', started: id + 100 }))
const knownHop = id => ({
  id: 'hop-' + id, accessId: String(id), url: origin + business, method: 'GET',
  order: { token, phase: 'click' },
})
const unknownHop = { ...knownHop(3), order: undefined }
function incomplete(events) {
  let accounting
  assert.throws(() => splitBusiness(receipts, events, { accessStart: 0, eventStart: 0, token }, origin), error => {
    accounting = error.accounting
    return accounting?.listBusinessRequests === null
  })
  return accounting
}
function businessMisses(accounting) {
  return evaluateTargets([{ ...accounting, kind: 'list-click', profile: 'fast', protocol: 'h2' }])
}
const lowerTwo = incomplete([knownHop(1), knownHop(2), unknownHop])
assert.equal(lowerTwo.confirmedBusinessRequestsLowerBound, 2)
assert.deepEqual(businessMisses(lowerTwo).map(miss => [miss.metric, miss.value, miss.limit]), [
  ['business requests including prefetch (confirmed lower bound)', 2, 1],
])
assert.equal(businessMisses(incomplete([unknownHop])).length, 0)
assert.equal(businessMisses(incomplete([knownHop(1), unknownHop])).length, 0)
const disputed = incomplete([knownHop(1), knownHop(2), unknownHop, { ...knownHop(2), id: 'different-hop' }])
assert.equal(disputed.confirmedBusinessRequestsLowerBound, 1)
assert.equal(businessMisses(disputed).length, 0)

const sameUrl = '/api/paper-browse/open?probe=receipt-conflict'
const collisionReceipts = [1, 2, 3].map(id => ({
  id: String(id), url: id === 3 ? business : sameUrl,
  method: 'GET', started: 12 + id,
}))
const cancellation = { ...knownHop(2), id: 'cancelled', url: origin + sameUrl,
  wall: 11, accessId: undefined, failed: { wall: 17 } }
assert.throws(() => splitBusiness(collisionReceipts, [knownHop(1), cancellation, knownHop(3)],
  { token, eventStart: 0, accessStart: 0 }, origin), error => {
  assert.equal(error.accounting.listBusinessRequests, null)
  assert.equal(error.accounting.confirmedBusinessRequestsLowerBound, 1)
  assert.deepEqual(businessMisses(error.accounting), [])
  assert.match(error.message, /loadingFailed \(2 candidate receipts\)/)
  return true
})

const wireFont = '/assets/paper-fonts/termes-regular.32f7f7b9ff3749d7.woff2'
const wireServer = (id, url) => ({ id, url, method: 'GET', started: 30 })
const wireHop = (accessId, url, phase = 'click', extra) => ({
  ...knownHop(accessId), url: origin + url, order: { token, phase }, ...extra,
})
const wireCursor = { token, eventStart: 0, accessStart: 0 }
const wireRows = [wireServer('42', wireFont), wireServer('43', business)]
function verifyWireDispute(rows, hops, businessLower, fontLower) {
  for (const [include, lower] of [[undefined, businessLower], [includeFontAccess, fontLower]]) {
    assert.throws(() => splitBusiness(rows, hops, wireCursor, origin, include), error => {
      assert.equal(error.accounting.listBusinessRequests, null)
      assert.equal(error.accounting.confirmedBusinessRequestsLowerBound, lower)
      assert.match(error.message, /access 42|server access ID 42/)
      return true
    })
  }
}
for (const phase of ['click', 'after']) {
  verifyWireDispute(wireRows, [wireHop('42', wireFont, phase), wireHop('42', business, 'before'),
    wireHop('43', business)], 1, 0)
}
verifyWireDispute([wireServer('42', business)], [wireHop('42', business),
  wireHop('42', wireFont, 'click', { method: 'POST' })], 0, 0)
verifyWireDispute([wireServer('42', business), wireServer('42', wireFont)], [wireHop('42', business)], 0, 0)
verifyWireDispute([wireServer('42', wireFont)], [wireHop('42', wireFont, 'click', { id: 'redirect', hop: 0 }),
  wireHop('42', business, 'click', { id: 'redirect', hop: 1 })], 0, 0)
assert.throws(() => splitBusiness([wireServer('42', business)],
  [wireHop('42', business), wireHop('42', '/application.js', 'click', { method: 'POST' })], wireCursor, origin), /access 42/)
assert.equal(splitBusiness([wireServer('42', business)],
  [wireHop('42', business), wireHop('43', wireFont, 'click', { order: undefined })], wireCursor, origin).listBusinessRequests, 1)
assert.equal(splitBusiness([], [wireHop('42', business, 'click', { order: undefined })],
  wireCursor, origin, includeFontAccess).listBusinessRequests, 0)

const extensionlessFont = '/paper-assets/resource?id=font'
const extensionlessReceipts = [{ ...wireServer('42', extensionlessFont), status: 304 }]
const extensionless = wireHop('42', extensionlessFont, 'click', { type: 'Font', wireStatus: 304 })
for (const include of [undefined, includeFontAccess]) {
  assert.throws(() => splitBusiness(extensionlessReceipts, [{ ...extensionless, order: undefined }],
    wireCursor, origin, include), /no page phase.*access 42/)
  assert.equal(splitBusiness(extensionlessReceipts, [extensionless], wireCursor, origin, include).clickRequests, 1)
  for (const phase of ['before', 'after']) {
    assert.equal(splitBusiness(extensionlessReceipts, [{ ...extensionless, order: { token, phase } }],
      wireCursor, origin, include).listBusinessRequests, 0)
  }
}
const cancelledFont = { ...extensionless, id: 'cancel-font', accessId: undefined, wall: 25,
  failed: { wall: 35 }, wireStatus: undefined }
const cancelledOther = { ...cancelledFont, id: 'cancel-other', type: 'Fetch', order: { token, phase: 'before' } }
assert.equal(splitBusiness(extensionlessReceipts, [cancelledFont], wireCursor, origin, includeFontAccess).clickAccess[0].matchedBy, 'unique-failure')
for (const cancels of [[cancelledOther, cancelledFont], [cancelledFont, cancelledOther]]) {
  assert.throws(() => splitBusiness(extensionlessReceipts, cancels, wireCursor, origin, includeFontAccess), error => {
    assert.equal(error.accounting.listBusinessRequests, null)
    assert.equal(error.accounting.confirmedBusinessRequestsLowerBound, 0)
    return /loadingFailed/.test(error.message)
  })
}
const replyViaOtherType = '/assets/plain-resource'
const reverseReply = [{ ...wireServer('42', replyViaOtherType), status: 200 }]
assert.equal(splitBusiness(reverseReply, [wireHop('42', replyViaOtherType, 'click', { type: 'Font' })],
  wireCursor, origin, includeFontAccess).clickRequests, 1)
assert.equal(splitBusiness(reverseReply, [wireHop('42', replyViaOtherType, 'click', { type: 'Font' })],
  wireCursor, origin).clickRequests, 0)

function clippedWitness({ styles = {}, height = 0, boxTop = 2500, textTop = 2505, bodyClips = false } = {}) {
  const rect = (top, height) => ({ left: 0, right: 14, top, bottom: top + height, width: 14, height })
  const style = {
    visibility: 'visible', opacity: '1', contentVisibility: 'visible', clipPath: 'none', clip: 'auto', maskImage: 'none',
    rotate: 'none', perspective: 'none', transform: 'none', scale: 'none', contain: 'none',
    overflowX: 'visible', overflowY: 'visible', overflowClipMargin: '0px', fontWeight: '400', fontStyle: 'normal',
    borderTopLeftRadius: '0px', borderTopRightRadius: '0px', borderBottomLeftRadius: '0px', borderBottomRightRadius: '0px',
    getPropertyValue: () => '',
  }
  const root = { style: { ...style, overflowX: bodyClips ? 'auto' : 'visible' } }
  const body = { parentElement: root, style: { ...style, overflowY: 'auto' }, offsetHeight: 100, clientHeight: 100,
    clientTop: 0, getBoundingClientRect: () => rect(0, 100) }
  const box = { parentElement: body, style: { ...style, ...styles }, clientLeft: 0, clientTop: 0,
    offsetWidth: 14, clientWidth: 14, offsetHeight: height, clientHeight: height, getBoundingClientRect: () => rect(boxTop, height) }
  const element = { parentElement: box, style, closest: () => null }
  const node = { data: String.fromCodePoint(0x9F00), parentElement: element }
  const asset = { path: '/fallback', weight: 400, ranges: [[0x9F00, 0x9F00]] }
  let pending = true
  const context = {
    asset, shell: { querySelector: () => element }, window: {}, URL, NodeFilter: { SHOW_TEXT: 4 },
    getComputedStyle: element => element.style,
    location: { origin }, performance: { getEntriesByType: () => [{ name: origin + asset.path, startTime: 0, responseEnd: 1 }] },
    document: { scrollingElement: root, documentElement: root, body,
      createRange: () => ({ setStart() {}, setEnd() {}, getClientRects: () => [rect(textTop, 20)] }),
      createTreeWalker: () => ({ nextNode: () => pending ? (pending = false, node) : null }),
    },
  }
  return runInNewContext(`(${captureCrossFontWitnesses})(shell, {
    assets: [asset], termes: [{ weight: 400, style: 'normal', ranges: [] }],
    source: { regularChars: '', boldChars: '' },
  }, 0, 2).paths.length`, context)
}
for (const overflowY of ['hidden', 'clip', 'auto', 'scroll']) assert.equal(clippedWitness({ styles: { overflowY } }), 0, overflowY)
for (const contain of ['paint', 'layout paint', 'content', 'strict']) assert.equal(clippedWitness({ styles: { contain } }), 0, contain)
assert.equal(clippedWitness({ height: 100, styles: { overflowY: 'auto' }, textTop: 2700 }), 0)
assert.equal(clippedWitness({ height: 100, styles: { overflowY: 'scroll', transform: 'matrix(1, 0, 0, 1, 184, 0)' } }), 1)
assert.equal(clippedWitness({ height: 100, styles: { overflowY: 'auto', scale: '1.2' } }), 1)
assert.equal(clippedWitness({ bodyClips: true }), 0)
for (const styles of [
  { transform: 'matrix(1, 1, 0, 1, 0, 0)' }, { rotate: '15deg' }, { scale: '-1' },
  { transform: 'matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)' },
  { contentVisibility: 'auto' }, { opacity: '0' },
]) assert.equal(clippedWitness({ height: 100, styles }), 0, JSON.stringify(styles))

const listeners = new Map()
const nativeCalls = []
const returned = {}
const receiver = {}
class FakeButton {
  matches(selector) { return selector === '#paper' }
  contains(node) { return node === this }
}
class FakeXhr {
  send(value) {
    nativeCalls.push({ receiver: this, value, stack: new Error().stack })
    return returned
  }
}
const recordedWindow = {
  fetch(input, options) {
    nativeCalls.push({ receiver: this, converted: String(input), method: options.method, stack: new Error().stack })
    return returned
  },
  __eqbPaperOrderDocument: value => assert.equal(value, token),
  addEventListener(type, handler) { listeners.set(type, handler) },
}
recordedWindow.top = recordedWindow
runInNewContext(paperOrderSource, {
  window: recordedWindow, XMLHttpRequest: FakeXhr, Element: FakeButton, Node: FakeButton,
  location: { pathname: '/', search: '?view=browse' }, URLSearchParams,
  crypto: { randomUUID: () => token },
})
const recorder = recordedWindow.__eqbPaperOpenOrder
assert.equal(recorder.arm('#paper', 'hover'), token)
let conversions = 0
let methodReads = 0
const input = { toString() { conversions++; return 'http://native.example' } }
const options = { get method() { methodReads++; return 'GET' } }
const fakeButton = new FakeButton()
const dispatch = (type, relatedTarget = null) => listeners.get(type)({
  type, relatedTarget, composedPath: () => [fakeButton],
})
assert.equal(recordedWindow.fetch.call(receiver, input, options), returned) // prepared, no intent event yet
dispatch('pointerover', fakeButton)
assert.equal(recorder.snapshot().intent, null)
dispatch('pointerover')
assert.equal(recordedWindow.fetch.call(receiver, input, options), returned)
dispatch('pointerenter')
dispatch('click')
const xhr = new FakeXhr()
assert.equal(xhr.send('unread body'), returned)
recorder.markVisible()
assert.equal(recordedWindow.fetch.call(receiver, input, options), returned)
assert.equal(conversions, 3)
assert.equal(methodReads, 3)
assert.deepEqual(nativeCalls.map(({ stack }) => stack.match(/(?:fetch|send)(?:Before|Prefetch|Click|After)/)?.[0]),
  ['fetchBefore', 'fetchPrefetch', 'sendClick', 'fetchAfter'])
assert.equal(nativeCalls[0].receiver, receiver)
assert.equal(nativeCalls[2].receiver, xhr)
assert.equal(nativeCalls[2].value, 'unread body')
assert.deepEqual(JSON.parse(JSON.stringify(recorder.snapshot())), {
  token, mode: 'hover', intent: 1, click: 2, visible: 3, issue: null,
})

for (const receiver of [null, undefined]) {
  assert.equal(recordedWindow.fetch.call(receiver, input, options), returned)
  assert.equal(nativeCalls.at(-1).receiver, receiver)
  assert.equal(FakeXhr.prototype.send.call(receiver, 'untouched'), returned)
  assert.equal(nativeCalls.at(-1).receiver, receiver)
}
const callsBeforeNew = nativeCalls.length
assert.throws(() => new recordedWindow.fetch(input, options), { name: 'TypeError' })
assert.throws(() => new FakeXhr.prototype.send('untouched'), { name: 'TypeError' })
assert.equal(nativeCalls.length, callsBeforeNew)
assert.equal(conversions, 5)
assert.equal(methodReads, 5)

function bindinglessCDP(changeAfter = Infinity) {
  let reads = 0
  return Object.assign(new EventEmitter(), {
    send: async method => method === 'Page.getFrameTree'
      ? { frameTree: { frame: { id: 'frame', loaderId: ++reads > changeAfter ? 'new-loader' : 'loader' } } }
      : {},
  })
}
const bindingless = await installPaperOrderObserver(bindinglessCDP())
const vanished = await installPaperOrderObserver(bindinglessCDP(1))
const actions = []
const target = { paperId: 'fixture' }
const fakePage = {
  locator(selector) {
    if (!selector.startsWith('[data-open-paper-id=')) return { evaluateAll: async () => ({}) }
    return { first: () => ({
      waitFor: async () => {},
      scrollIntoViewIfNeeded: async () => { actions.push('scroll') },
      evaluate: async (callback, expected) => runInNewContext(`(${callback})(button, expected)`, {
        window: { __bench: {}, __eqbPaperOpenOrder: { snapshot: () => ({ token: 'doc' }) } }, performance,
        button: { click() { actions.push('click') } }, expected,
      }),
    }) }
  },
  async waitForFunction() { assert.equal(actions.at(-1), 'click') },
  async waitForTimeout() {},
  async evaluate(_callback, args) {
    if (args?.selector) return 'doc'
    return { bench: { visible: 441, started: 10, expected: target, visibleGroups: [], longtasks: [] },
      timeOrigin: 0, marks: [], nav: { responseEnd: 1, transferSize: 1, protocol: 'h2' },
      resources: [{ name: origin + '/assets/paper-fonts/han-400-test.woff2', startTime: 11, transferSize: 760 }],
    }
  },
}
const measurements = []
const errors = []
const booking = createPaperScenarioLedger(['list-click', 'list-focus', 'list-hover'].map(kind => ({
  kind, paperId: target.paperId, run: 0,
})), measurements, errors)
await booking.run('list-click', () => openFromList(fakePage, { base: origin, access: [] }, target, [], bindingless))
await booking.run('list-focus', () => openFromList(fakePage, { base: origin, access: [] }, target, [], vanished))
const missingButton = { ...fakePage, locator: () => ({ first: () => ({ waitFor: async () => { throw new Error('button disappeared') } }) }) }
await booking.run('list-hover', () => openFromList(missingButton, { base: origin, access: [] }, target, [], bindingless))
assert.deepEqual(booking.close('unattempted').map(row => row.status), ['unresolved', 'failed', 'failed'])
assert.deepEqual(actions, ['scroll', 'click'])
assert.equal(measurements[0].visible, 431)
assert.equal(measurements[0].fontTransferBytes, 760)
assert.equal(measurements[0].listBusinessRequests, null)
assert.match(errors[1].error, /Target document changed/)
assert.match(errors[2].error, /button disappeared/)

for (const mode of ['observed-navigation', 'unobserved-navigation', 'stable-delay']) {
  let loaderId = 'original'
  let checks = 0
  let collections = 0
  const wireEvents = []
  const front = { base: origin, access: [wireServer('43', business)] }
  const cdp = Object.assign(new EventEmitter(), {
    async send(method) {
      if (method === 'Debugger.getScriptSource') return { scriptSource: paperOrderSource }
      if (method === 'Page.getFrameTree') {
        checks++
        return { frameTree: { frame: { id: 'frame', loaderId } } }
      }
    },
  })
  const order = await installPaperOrderObserver(cdp)
  cdp.emit('Page.frameNavigated', { frame: { id: 'frame', loaderId } })
  cdp.emit('Runtime.executionContextCreated', { context: { id: 7, auxData: { isDefault: true, frameId: 'frame' } } })
  cdp.emit('Runtime.bindingCalled', { name: '__eqbPaperOrderDocument', executionContextId: 7, payload: token })
  cdp.emit('Debugger.scriptParsed', { url: 'eqb-bench-paper-open-order.js', scriptId: 'script', executionContextId: 7 })
  const page = { async evaluate(_fn, args) {
    if (args?.selector) return token
    collections++
    if (mode === 'unobserved-navigation') {
      loaderId = 'replacement'
      return null
    }
    if (mode === 'observed-navigation') {
      loaderId = 'replacement'
      cdp.emit('Page.frameNavigated', { frame: { id: 'frame', loaderId } })
    }
    if (collections === 3) wireEvents.push({ ...wireHop('43', business), ...phaseRequest, loaderId })
    return { token, intent: 1, click: 1, visible: 2 }
  } }
  const cursor = { ...await order.arm(page, '#open', 'click'), order, eventStart: 0, accessStart: 0 }
  if (mode === 'stable-delay') {
    const cost = {}
    const settled = await settleListAccess(front, wireEvents, cursor, page, undefined, cost)
    assert.equal(settled.clickRequests, 1)
    assert.equal(collections, 3)
    assert.equal(checks, 2)
    assert.equal(cost.polls, 3)
    assert.equal(cost.splits, 3)
    assert.equal(cost.sessionEvents, 1)
    assert.equal(cost.scannedEvents, 1)
    assert.equal(cost.scannedProxyRows, 3)
    assert(cost.totalMs >= cost.collectMs + cost.splitMs)
  } else {
    await assert.rejects(settleListAccess(front, wireEvents, cursor, page), TargetDocumentChangedError)
    assert.equal(collections, 1)
    assert.equal(checks, mode === 'unobserved-navigation' ? 3 : 2)
  }
}

function sourceAnimation(playState, { pending = false, endTime = 10 } = {}) {
  return { playState, pending, effect: { getComputedTiming: () => ({ endTime }) } }
}

function sourceCensusFixture(mutate, { ancestorAnimations = [], now = 40 } = {}) {
  const browser = { performance: { timeOrigin: 100, now: () => now }, window: { __bench: { visible: 33 } },
    Node: { TEXT_NODE: 3 }, setTimeout, clearTimeout }
  const target = { paperId: 'source', version: 1, digest: 'sha256:source', expectedGroupIds: ['first'] }
  const frame = { timeOrigin: 100, visible: 33, target }
  const rect = { width: 5, height: 5 }
  const surface = { getClientRects: () => [rect] }
  const group = { dataset: { paperBrowseAnchor: 'first', paperGroupStatus: 'rendered' }, querySelectorAll: () => [surface] }
  const originalText = { nodeType: 3, data: '甲' }
  const bold = { parentElement: null, closest: () => null, childNodes: [{ nodeType: 3, data: '重' }] }
  const initialAnimation = sourceAnimation('running')
  Object.defineProperty(initialAnimation, 'finished', { get: () => Promise.resolve().then(() => {
    initialAnimation.playState = 'finished'
    mutate?.({ browser, shell, shells, group, rect, originalText, zooms, groups, zoom, bold })
  }) })
  const zoom = {
    childNodes: [originalText], closest: () => null, parentElement: null,
    getAnimations: () => [initialAnimation],
    querySelectorAll: selector => selector === '*'
      ? [bold] : selector === '.ps-page, .wp-page' ? [surface] : [],
  }
  const groups = [group]
  const zooms = [zoom]
  const shell = {
    dataset: { paperId: 'source', sourceAssetVersion: '1', publicationDigest: 'sha256:source' },
    getAnimations: () => ancestorAnimations,
    querySelector: selector => selector.includes('.ps-page') ? surface : null,
    querySelectorAll: selector => selector === '.paper-browse-zoom' ? zooms : groups,
  }
  const shells = [shell]
  zoom.parentElement = shell
  bold.parentElement = zoom
  browser.document = {
    fonts: { status: 'loaded' },
    querySelector: () => null, querySelectorAll: selector => selector === '.paper-browse-shell' ? shells : [],
  }
  browser.getComputedStyle = element => ({
    display: 'block', visibility: 'visible', opacity: element.opacity ?? '1', contentVisibility: 'visible',
    fontWeight: element === bold ? '700' : '400', fontStyle: 'normal',
  })
  let evaluations = 0
  const page = { evaluate: code => { evaluations++; return runInNewContext(code, browser) } }
  return { page, cold: { sourceFrame: frame, visible: 33, fontTransferBytes: 1500, census: { regular: 1 } },
    evaluations: () => evaluations }
}

const sourceCensus = sourceCensusFixture()
const complete = await completeCrossFontSource(sourceCensus.page, sourceCensus.cold)
assert.equal(complete.census.regularChars, '甲')
assert.equal(complete.census.boldChars, '重')
assert.equal(sourceCensus.evaluations(), 2)
assert(Number.isFinite(complete.animationCheckMs))
for (const [mutate, reason] of [
  [({ shell, originalText }) => { shell.dataset.paperId = 'replacement'; originalText.data = '乙' }, /shell or publication changed/],
  [({ shells }) => { shells.length = 0 }, /shell or publication changed/],
  [({ shells, shell }) => { shells.push(shell) }, /shell or publication changed/],
  [({ zooms }) => { zooms.length = 0 }, /no unique Paper surface/],
  [({ groups }) => { groups.length = 0 }, /Incomplete paper groups/],
  [({ rect }) => { rect.height = 0 }, /no positive area/],
  [({ shell }) => { delete shell.dataset.publicationDigest }, /shell or publication changed/],
  [({ shell }) => { shell.dataset.sourceAssetVersion = '2' }, /shell or publication changed/],
  [({ browser }) => { browser.performance.timeOrigin = 101 }, /document or signed frame changed/],
  [({ browser }) => { browser.document.fonts.status = 'loading' }, /still loading/],
]) {
  const fixture = sourceCensusFixture(mutate)
  const result = await completeCrossFontSource(fixture.page, fixture.cold)
  assert.equal(result.census, null)
  assert.match(result.error, reason)
  assert(Number.isFinite(result.collectionMs))
}

for (const state of [
  sourceAnimation('running'), sourceAnimation('idle', { pending: true }), sourceAnimation('paused'), sourceAnimation('unknown'),
]) {
  const fixture = sourceCensusFixture(({ zoom, zooms, bold }) => {
    const replacement = { ...zoom, getAnimations: () => [state] }
    zooms[0] = replacement
    bold.parentElement = replacement
    bold.opacity = '0'
  })
  const result = await completeCrossFontSource(fixture.page, fixture.cold)
  assert.equal(result.census, null)
  assert.match(result.error, /unfinished entrance animations/)
  assert.equal(fixture.evaluations(), 2)
}

const ancestors = []
const lateAncestor = sourceCensusFixture(() => ancestors.push(sourceAnimation('running')), { ancestorAnimations: ancestors })
assert.match((await completeCrossFontSource(lateAncestor.page, lateAncestor.cold)).error, /unfinished entrance animations/)

const harmlessAnimations = [
  sourceAnimation('finished'), sourceAnimation('idle'), sourceAnimation('running', { endTime: Infinity }),
]
const stable = sourceCensusFixture(({ zoom }) => { zoom.getAnimations = () => harmlessAnimations }, { ancestorAnimations: harmlessAnimations })
const stableResult = await completeCrossFontSource(stable.page, stable.cold)
assert.equal(stableResult.census.regularChars, '甲')
assert.equal(stableResult.census.boldChars, '重')
const staticallyHidden = sourceCensusFixture(({ bold }) => { bold.opacity = '0' })
const staticResult = await completeCrossFontSource(staticallyHidden.page, staticallyHidden.cold)
assert.equal(staticResult.census.regularChars, '甲')
assert.equal(staticResult.census.boldChars, '')

const paused = sourceAnimation('paused')
Object.defineProperty(paused, 'finished', { get: () => { throw new Error('Paused promise was read') } })
const pausedBeforeWait = sourceCensusFixture(undefined, { ancestorAnimations: [paused] })
assert.match((await completeCrossFontSource(pausedBeforeWait.page, pausedBeforeWait.cold)).error, /cannot finish while waiting/)
assert.equal(pausedBeforeWait.evaluations(), 1)

const neverFinishes = { ...sourceAnimation('running'), finished: new Promise(() => {}) }
const overBudget = sourceCensusFixture(undefined, { ancestorAnimations: [neverFinishes], now: 29995 })
assert.match((await completeCrossFontSource(overBudget.page, overBudget.cold)).error, /exceeded the scenario timeout/)
assert.equal(overBudget.evaluations(), 1)

for (const response of [undefined, { path: '/assets/paper-fonts/han-400-fallback-114.657a610d0086ff9d.woff2', status: 200 },
  { path: wireFont, status: 304 }, 'skip-cross']) {
  const rows = []
  const failures = []
  const measurement = { ...sourceCensus.cold, crossFontSource: null, crossFontSourceError: 'source replaced' }
  const ledger = createPaperScenarioLedger(['cold', 'cross-paper', 'list-click'].map(kind => ({ kind, profile: 'fast' })), rows, failures)
  await ledger.run('cold', async () => measurement)
  const front = { base: origin, access: response?.path ? [{ ...wireServer('42', response.path), status: response.status }] : [] }
  const events = response?.path ? [wireHop('42', response.path, 'click', { type: 'Font', wireStatus: response.status })] : []
  const cursor = { ...wireCursor, crossFonts: { source: null, sourceError: measurement.crossFontSourceError, historyStart: 0 },
    order: { assertObservedDocument() {}, collect: async () => events } }
  await ledger.run('cross-paper', async () => ({
    ...await settleCrossFonts(front, events, cursor, {}, { crossFontWitnesses: { paths: [response?.path] } }),
    listBusinessRequests: 1, protocol: 'h2',
  }), response === 'skip-cross' ? 'target missing' : undefined)
  await ledger.run('list-click', async () => ({ listBusinessRequests: 1 }))
  assert.deepEqual(ledger.close().map(row => row.status), ['unresolved', response === 'skip-cross' ? 'missing' : 'unresolved', 'measured'])
  assert.equal(rows[0].visible, 33)
  assert.equal(rows[0].fontTransferBytes, 1500)
  assert.equal(failures.length, 2)
  assert.match(failures[0].error, /source replaced/)
  if (response !== 'skip-cross') {
    assert.equal(rows[1].crossFontRequests, Number(Boolean(response)))
    assert.equal(rows[1].crossFontExceptions.length, 0)
    assert.equal(rows[1].crossFontViolations.length, Number(Boolean(response)))
    assert.equal(evaluateTargets([rows[1]]).filter(miss => miss.metric.startsWith('cross-paper font')).length, Number(Boolean(response)))
  }
}

for (const changeAfter of [2, 5]) {
  const changed = await installPaperOrderObserver(bindinglessCDP(changeAfter))
  const replacementRows = []
  const replacementFailures = []
  const replacementLedger = createPaperScenarioLedger([{ kind: 'list-click' }, { kind: 'warm-reload' }],
    replacementRows, replacementFailures)
  await replacementLedger.run('list-click', () => openFromList(fakePage, { base: origin, access: [] }, target, [], changed))
  await replacementLedger.run('warm-reload', async () => ({ visible: 212 }))
  assert.deepEqual(replacementLedger.close().map(row => row.status), ['failed', 'measured'])
  assert.match(replacementFailures[0].error, /Target document changed/)
  assert.equal(replacementRows.some(row => row.visible === 431 || row.fontTransferBytes === 760), false)
}

const termReceipt = { id: '91', status: 304, url: '/assets/paper-fonts/termes-regular.32f7f7b9ff3749d7.woff2' }
for (const { unknown, receipts, metric } of [
  { unknown: true, receipts: [], metric: null },
  { unknown: true, receipts: [termReceipt], metric: 'cross-paper font requests on server (confirmed lower bound)' },
  { unknown: false, receipts: [termReceipt], metric: 'cross-paper font requests on server' },
]) {
  const rows = []
  const failures = []
  const ledger = createPaperScenarioLedger([{ kind: 'cross-paper' }, { kind: 'warm-reload' }], rows, failures)
  await ledger.run('cross-paper', async () => ({
    profile: 'fast', protocol: 'h2', listBusinessRequests: 1, fontAccess: receipts, fontTransferBytes: 0,
    crossFontRequests: unknown ? null : receipts.length, crossFontViolations: receipts,
    crossFontUnresolved: unknown ? ['unclassified font receipt'] : undefined,
  }))
  await ledger.run('warm-reload', async () => ({ visible: 812 }))
  assert.deepEqual(ledger.close().map(row => row.status), [unknown ? 'unresolved' : 'measured', 'measured'])
  assert.equal(rows[0].listBusinessRequests, 1)
  assert.equal(failures.length, Number(unknown))
  assert.deepEqual(evaluateTargets(rows).map(item => [item.metric, item.value, item.limit]), metric ? [[metric, 1, 0]] : [])
}

const ledgerRows = []
const ledgerFailures = []
const ledger = createPaperScenarioLedger(['list-click', 'list-hover', 'list-focus', 'redeploy'].map(kind => ({
  kind, paperId: 'fixture', run: 0,
})), ledgerRows, ledgerFailures)
await ledger.run('list-click', async () => ({ listBusinessRequests: null, visible: 415, unresolved: ['missing page evidence'] }))
await ledger.run('list-hover', async () => { throw new Error('test hover failure') })
await ledger.run('list-focus', async () => ({ listBusinessRequests: 1, visible: 270 }))
assert.deepEqual(ledger.close('missing warm prerequisite').map(row => row.status), ['unresolved', 'failed', 'measured', 'missing'])
assert.deepEqual(ledgerRows.map(row => row.visible), [415, 270])
assert.deepEqual(ledgerFailures.map(row => row.kind), ['list-click', 'list-hover', 'redeploy'])

const rendered = { id: 'first', status: 'rendered', hasSurface: true }
const second = { id: 'second', status: 'rendered', hasSurface: true }
assert.doesNotThrow(() => assertCompletePaperGroups(['first', 'second'], [rendered, second, { id: 'historical', status: 'unsupported' }], ['historical']))
assert.throws(() => assertCompletePaperGroups(['first', 'second'], [rendered, { ...second, hasSurface: false }]), /second/)
assert.throws(() => assertCompletePaperGroups(['first', 'second'], [rendered]), /second/)

assert.throws(() => assertCompletePaperGroups(['first'], [rendered, second]), /second expected 0, got 1/)
assert.throws(() => assertCompletePaperGroups(['first'], [rendered, rendered]), /first expected 1, got 2/)
assert.throws(() => assertCompletePaperGroups(['first'], [rendered, { ...rendered, status: 'failed' }]), /failed first/)
assert.throws(() => assertCompletePaperGroups(['first'], [{ ...rendered, status: 'unsupported' }], ['first']), /failed first/)

const frame = []
let now = 10
const positive = { width: 200, height: 300 }
let secondSurfaces = []
let firstPageRects = [positive]
const card = (id, surfaces) => ({
  dataset: { paperBrowseAnchor: id, paperGroupStatus: 'rendered' },
  querySelectorAll: () => surfaces.map(rects => ({ getClientRects: () => rects })),
})
const shell = {
  dataset: { paperId: 'fixture', sourceAssetVersion: '1', publicationDigest: 'fixture-digest' },
  querySelector: () => ({ getClientRects: () => firstPageRects }),
  querySelectorAll: () => [card('first', [[positive]]), card('second', secondSurfaces)],
}
const sandbox = {
  window: {},
  performance: { now: () => now },
  requestAnimationFrame: callback => frame.push(callback),
  document: {
    querySelector: selector => selector === '.paper-browse-shell' ? shell : null,
    querySelectorAll: () => [],
    fonts: Object.assign(['EQB Termes', 'EQB Source Han Serif'].map(family => ({ family, status: 'loaded' })), { status: 'loaded' }),
  },
}
await addPaperProbe({ addInitScript: ({ content }) => runInNewContext(content, sandbox) }, {
  paperId: 'fixture', version: 1, digest: 'fixture-digest', expectedGroupIds: ['first', 'second'],
})
frame.shift()()
assert.equal(sandbox.window.__bench.visible, null, 'a laid-out first group cannot sign an incomplete frame')
assert.match(sandbox.window.__bench.groupError, /failed second/)
for (const empty of [{ width: 0, height: 0 }, { width: 200, height: 0 }, { width: 0, height: 300 }]) {
  secondSurfaces = [[empty]]
  frame.shift()()
  assert.equal(sandbox.window.__bench.visible, null, 'a rect without positive area does not sign a complete frame')
}
secondSurfaces = [[positive], [{ width: 200, height: 0 }]]
frame.shift()()
assert.equal(sandbox.window.__bench.visible, null, 'a second surface of the same group must also have area')
secondSurfaces = [[{ width: 200, height: 0 }, positive], [positive]]
firstPageRects = [{ width: 0, height: 300 }]
frame.shift()()
assert.equal(sandbox.window.__bench.visible, null, 'first page needs positive area even when all groups have it')
firstPageRects = [positive]
now = 28
frame.shift()()
assert.equal(sandbox.window.__bench.visible, 28)
assert.equal(Array.from(sandbox.window.__bench.visibleGroups).length, 2)

assert.deepEqual(expectedPaperFamilies('English', 400, true), new Set(['termes']))
assert.deepEqual(expectedPaperFamilies('龘', 700, false), new Set(['han']))
assert.deepEqual(expectedPaperFamilies('English 龘', 400, false), new Set(['termes', 'han']))
assert(matchesPaperFace('TeXGyreTermes-BoldItalic', 700, true))
assert(!matchesPaperFace('TeXGyreTermes-Regular', 400, true))
console.log('PASS direct hop phase/type, fixed census, unresolved lower bound, transparent receiver, missing-binding measurement and prior paper guards')
