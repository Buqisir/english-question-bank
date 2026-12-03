import assert from 'node:assert/strict'
import { paperOpenCriticalChain } from './lib/paper-open-critical-chain.mjs'
import { assertCompletePaperGroups, splitListBusinessAccess } from './bench-paper-open.mjs'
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
  ...row, expectedWire: true, wireObserved: false,
} : row), cursor, origin, 100, 110), /wire response pending/)

const rendered = { id: 'first', status: 'rendered', hasSurface: true }
const second = { id: 'second', status: 'rendered', hasSurface: true }
assert.doesNotThrow(() => assertCompletePaperGroups(['first', 'second'], [rendered, second, { id: 'historical', status: 'unsupported' }], ['historical']))
assert.throws(() => assertCompletePaperGroups(['first', 'second'], [rendered, { ...second, hasSurface: false }]), /second/)
assert.throws(() => assertCompletePaperGroups(['first', 'second'], [rendered]), /second/)

assert.throws(() => assertCompletePaperGroups(['first'], [rendered, second]), /second expected 0, got 1/)
assert.throws(() => assertCompletePaperGroups(['first'], [rendered, rendered]), /first expected 1, got 2/)
assert.throws(() => assertCompletePaperGroups(['first'], [rendered, { ...rendered, status: 'failed' }]), /failed first/)
assert.throws(() => assertCompletePaperGroups(['first'], [{ ...rendered, status: 'unsupported' }], ['first']), /failed first/)

assert.deepEqual(expectedPaperFamilies('English', 400, true), new Set(['termes']))
assert.deepEqual(expectedPaperFamilies('龘', 700, false), new Set(['han']))
assert.deepEqual(expectedPaperFamilies('English 龘', 400, false), new Set(['termes', 'han']))
assert(matchesPaperFace('TeXGyreTermes-BoldItalic', 700, true))
assert(!matchesPaperFace('TeXGyreTermes-Regular', 400, true))
console.log('PASS weighted network paths, gap-free list partition, complete paper groups and text-derived font families')
