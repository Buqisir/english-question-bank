#!/usr/bin/env node
// Health check S12 (2026-12-09): the vocabulary PDF render visits the site as
// the requesting teacher. Two renders for two accounts must not share browser
// state, and the session cookie must reach only the site origin.
//
// Real Chromium, real renderVocabularySetPdf, fake site: the page records the
// localStorage it found and leaves a marker for the next render, and loads an
// image from a second host that records any Cookie header it receives.
import { createServer } from 'node:http'

import { closeChromiumPool } from '../server/draft-paper/chromiumPool.mjs'
import { renderVocabularySetPdf } from '../server/vocabulary/vocabularyPdfRenderer.mjs'

let passed = 0
let failed = 0
function assert(name, condition, details = '') {
  if (condition) { passed += 1; console.log(`PASS ${name}`) } else { failed += 1; console.error(`FAIL ${name}${details ? `\n  ${details}` : ''}`) }
}

const seen = []
const thirdPartyCookies = []
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))
const thirdParty = createServer((request, response) => {
  thirdPartyCookies.push(request.headers.cookie || '')
  response.writeHead(200, { 'content-type': 'image/svg+xml' })
  response.end('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>')
})
const thirdPartyPort = await listen(thirdParty)
const site = createServer((request, response) => {
  const url = new URL(request.url, 'http://x')
  if (url.pathname === '/report') {
    seen.push({ cookie: request.headers.cookie || '', stored: url.searchParams.get('stored') })
    response.writeHead(204)
    response.end()
    return
  }
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  response.end(`<!doctype html><html><body>
    <div data-vocabulary-print-state="loading"><div class="vocabulary-print-page">x</div>
    <img src="http://localhost:${thirdPartyPort}/pixel.svg"></div>
    <script>
      const stored = localStorage.getItem('previous-teacher')
      localStorage.setItem('previous-teacher', 'was-here')
      fetch('/report?stored=' + encodeURIComponent(stored ?? 'none')).then(() => {
        document.querySelector('[data-vocabulary-print-state]').setAttribute('data-vocabulary-print-state', 'ready')
      })
    </script></body></html>`)
})
const sitePort = await listen(site)
const origin = `http://127.0.0.1:${sitePort}`

try {
  for (const token of ['teacher-a-token', 'teacher-b-token']) {
    const result = await renderVocabularySetPdf({
      origin,
      cookie: `other=1; eqb_session=${token}; theme=dark`,
      setId: 'set-1',
      accent: 'uk',
      kind: 'dictation',
      expectedQrCount: 0,
    })
    assert(`render for ${token} produces a PDF`, Buffer.from(result.pdfBytes).subarray(0, 4).toString() === '%PDF')
  }
  assert('both renders reported', seen.length === 2, JSON.stringify(seen))
  assert('the first render starts with empty storage', seen[0]?.stored === 'none', JSON.stringify(seen[0]))
  assert('the second render does not see the first teacher\'s storage', seen[1]?.stored === 'none', JSON.stringify(seen[1]))
  assert('each render sends only its own session cookie to the site',
    seen[0]?.cookie === 'eqb_session=teacher-a-token' && seen[1]?.cookie === 'eqb_session=teacher-b-token', JSON.stringify(seen))
  assert('no cookie reaches another host', thirdPartyCookies.length >= 1 && thirdPartyCookies.every(value => value === ''), JSON.stringify(thirdPartyCookies))
} finally {
  await closeChromiumPool()
  site.close()
  thirdParty.close()
}

console.log(`\nVocabulary render isolation verify ${failed ? 'FAILED' : 'passed'}: ${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
