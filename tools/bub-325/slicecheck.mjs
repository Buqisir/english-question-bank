// Calls the slice endpoint and the full open for the same paper; checks the
// slice with the sheet's check and compares gzip sizes. Scratch, not committed.
import { gzipSync } from 'node:zlib'
const ROOT = '/home/user/english-question-bank'
const { assertScreenSlice } = await import(ROOT + '/shared/paper-browse/paperSlice.mjs')
const API = 'http://127.0.0.1:9922'
const r = await fetch(API + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'member1', password: 'bub325-member-pw-1' }) })
const headers = { cookie: r.headers.getSetCookie().map(c => c.split(';')[0]).join('; '), 'accept-encoding': 'identity' }
const cases = [
  ['paper-2024-ii', ['group-2024-ii-reading-c']],
  ['paper-2024-ii', ['group-2024-ii-cloze', 'group-2024-ii-writing-continuation']],
  ['paper-zj-2025-jan', ['group-zj-2025-jan-seven-choices']],
  ['paper-mock-listening-2026', null],
]
for (const [paperId, groups0] of cases) {
  const full = await (await fetch(`${API}/api/paper-browse/open?paperId=${paperId}`, { headers })).json()
  const all = full.consumption.selections.flatMap(s => s.groupIds)
  const groups = groups0 ?? all.slice(0, 1)
  const q = new URLSearchParams({ paperId }); groups.forEach(g => q.append('groupId', g))
  const res = await fetch(`${API}/api/paper-browse/slice?${q}`, { headers })
  const text = await res.text()
  if (!res.ok) { console.log(paperId, groups, res.status, text.slice(0, 300)); continue }
  const slice = JSON.parse(text)
  assertScreenSlice(slice.consumption, paperId, groups)
  console.log(paperId, groups.join(','), 'slice gz', gzipSync(text).length, 'full gz', gzipSync(JSON.stringify(full)).length,
    'cache', res.headers.get('cache-control'), 'vary', res.headers.get('vary'))
}
// Rejections
for (const qs of ['paperId=paper-2024-ii&groupId=group-2020-i-cloze', 'paperId=paper-2024-ii', 'paperId=paper-2024-ii&groupId=a&groupId=a']) {
  const res = await fetch(`${API}/api/paper-browse/slice?${qs}`, { headers }); console.log(qs, res.status, (await res.json()).code)
}
const anon = await fetch(`${API}/api/paper-browse/slice?paperId=paper-2024-ii&groupId=group-2024-ii-cloze`); console.log('anon', anon.status)
