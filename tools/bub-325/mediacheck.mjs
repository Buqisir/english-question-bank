const API = 'http://127.0.0.1:9922'
const r = await fetch(API + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'member1', password: 'bub325-member-pw-1' }) })
const cookie = r.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
const p = 'paper-mock-listening-2026'
for (const groups of [['group:paper-mock-listening-2026:listening.short-dialogue', 'group:paper-mock-listening-2026:listening.long-form'], ['group:reading-a']]) {
  const q = new URLSearchParams({ paperId: p }); for (const g of groups) q.append('groupId', g)
  const res = await fetch(`${API}/api/paper-browse/slice?${q}`, { headers: { cookie, origin: API } })
  const buf = Buffer.from(await res.arrayBuffer()); const ct = res.headers.get('content-type')
  const text = buf.toString('latin1'); const m = text.match(/"mediaArtifacts":\[(.*?)\]/s)
  console.log(groups.map(g => g.split(':').pop()).join('+'), res.status, ct.split(';')[0], 'bytes', buf.length, 'mediaArtifacts', m ? (m[1].match(/"mediaId"/g) || []).length : 'none', 'parts', (text.match(/content-disposition/gi) || []).length)
}
const res = await fetch(`${API}/api/paper-browse/open?paperId=${p}`, { headers: { cookie, origin: API } })
const t = Buffer.from(await res.arrayBuffer()).toString('latin1')
console.log('full open', res.status, res.headers.get('content-type').split(';')[0], (t.match(/"mediaArtifacts":\[(.*?)\]/s)?.[1].match(/"mediaId"/g) || []).length, 'audio refs', (t.match(/audio/gi) || []).length)
