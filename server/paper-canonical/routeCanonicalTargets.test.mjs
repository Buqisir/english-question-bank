// BUB-554: the server's beforeHandle runs the route gate before a route's
// canonicalTargets, and a failing target list or prepare never changes what the
// handler does.
import assert from 'node:assert/strict'
import test from 'node:test'
import { defineRoute } from '../router/index.mjs'
import { serverRouteBeforeHandle } from '../api.mjs'
import { pathPaperTarget } from './routeCanonicalTargets.mjs'

function input(context) {
  const response = { status: null, writeHead(status) { this.status = status }, end() {} }
  return { response, context, match: ['/x/paper-a', 'paper-a'], url: new URL('http://local/x/paper-a?version=v3') }
}

function contextWith(prepared, extra = {}) {
  return { prepareCanonicalTargets: async targets => { prepared.push(targets) }, ...extra }
}

test('a refused caller never starts a validation', async () => {
  const prepared = []
  let asked = false
  const route = defineRoute('GET', /^\/x\/([^/]+)$/, () => {}, {
    ownerOnly: true,
    canonicalTargets: () => { asked = true; return [{ paperId: 'paper-a', consumerId: 'screen' }] },
  })
  const call = input(contextWith(prepared, { authMode: 'enforced', session: { role: 'member' } }))
  assert.equal(await serverRouteBeforeHandle(route, call), true)
  assert.equal(call.response.status, 403)
  assert.equal(asked, false, 'targets are not even listed for a refused caller')
  assert.deepEqual(prepared, [])
})

test('an allowed caller gets its targets prepared before the handler', async () => {
  const prepared = []
  const route = defineRoute('GET', /^\/x\/([^/]+)$/, () => {}, { canonicalTargets: pathPaperTarget })
  assert.equal(await serverRouteBeforeHandle(route, input(contextWith(prepared))), false)
  assert.deepEqual(prepared, [[{ paperId: 'paper-a', consumerId: 'screen', version: 'v3' }]])
})

test('a failing target list or prepare leaves the handler to run as before', async () => {
  const throwing = defineRoute('GET', /^\/x\/([^/]+)$/, () => {}, { canonicalTargets: () => { throw new Error('no store') } })
  const prepared = []
  assert.equal(await serverRouteBeforeHandle(throwing, input(contextWith(prepared))), false)
  assert.deepEqual(prepared, [])
  const route = defineRoute('GET', /^\/x\/([^/]+)$/, () => {}, { canonicalTargets: pathPaperTarget })
  const failing = { prepareCanonicalTargets: async () => { throw new Error('worker down') } }
  assert.equal(await serverRouteBeforeHandle(route, input(failing)), false)
})

test('a route without canonicalTargets prepares nothing', async () => {
  const prepared = []
  const route = defineRoute('GET', /^\/x\/([^/]+)$/, () => {})
  assert.equal(await serverRouteBeforeHandle(route, input(contextWith(prepared))), false)
  assert.deepEqual(prepared, [])
})
