import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { runInNewContext } from 'node:vm'
import { paperOpenCriticalChain } from './lib/paper-open-critical-chain.mjs'
import { addPaperProbe, assertCompletePaperGroups, observeNetwork, splitListBusinessAccess } from './bench-paper-open.mjs'
import { expectedPaperFamilies, matchesPaperFace } from './lib/assert-paper-fonts.mjs'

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
console.log('PASS weighted network paths, exact and unique request receipts, same-frame group readiness and text-derived font families')
