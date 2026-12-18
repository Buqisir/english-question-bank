// results.jsonl → Markdown 表（中位数 / 最差，单位 ms）
import { readFileSync } from 'node:fs'
const rows = readFileSync('out/results.jsonl', 'utf8').trim().split('\n').map((l) => JSON.parse(l))
const AP = { a: '1 按块摆放', b: '2 整篇 PM（hugs7）', c: '3 Paged.js 重排' }
const f = (s) => (s && s.n ? `${s.median} / ${s.worst}` : '—')
const out = []
for (const cpu of [1, 4]) {
  out.push(`\n### 改一个字到页面稳定（CPU ${cpu === 1 ? '不降速' : '降速 4 倍'}，中位数 / 最差 ms，10 次）\n`)
  out.push('| 做法 | 样本 | 页数 | 首页·不换行 | 首页·折出新行 | 中间页·不换行 | 中间页·折出新行 | 末页·不换行 | 末页·折出新行 | 首排 ms |')
  out.push('|---|---|---|---|---|---|---|---|---|---|')
  for (const ap of 'abc') for (const n of [4, 12, 20]) {
    const r = rows.filter((x) => x.ap === ap && x.n === n && x.cpu === cpu)
    if (!r.length) continue
    const init = r.find((x) => x.test === 'init')
    const e = (w, m) => { const x = r.find((y) => y.test === 'edit' && y.where === w && y.mode === m); return x ? (x.skipped ? '无样本' : f(x.latency) + (m === 'full' && x.wrappedRuns < 10 ? `（折行 ${x.wrappedRuns}/10）` : '')) : '—' }
    out.push(`| ${AP[ap]} | ${n} 页 | ${init?.pages ?? '—'} | ${e('first', 'short')} | ${e('first', 'full')} | ${e('middle', 'short')} | ${e('middle', 'full')} | ${e('last', 'short')} | ${e('last', 'full')} | ${init ? Math.round(init.initialLayoutMs) : '—'} |`)
  }
}
for (const cpu of [1, 4]) {
  out.push(`\n### 连续打 50 个字（每 80 ms 一个）与块操作（CPU ${cpu === 1 ? '不降速' : '降速 4 倍'}，10 次）\n`)
  out.push('| 做法 | 样本 | 超过 50 ms 的长帧数（中位/最差） | 最长一帧 ms（中位/最差） | 插入块 | 删除块 | 拖动块（第 1 页→答案页前） | 拖回 |')
  out.push('|---|---|---|---|---|---|---|---|')
  for (const ap of 'abc') for (const n of [4, 12, 20]) {
    const r = rows.filter((x) => x.ap === ap && x.n === n && x.cpu === cpu)
    const t = r.find((x) => x.test === 'typing'), b = r.find((x) => x.test === 'blocks')
    if (!t && !b) continue
    out.push(`| ${AP[ap]} | ${n} 页 | ${t ? f(t.longFrames) : '—'} | ${t ? f(t.maxFrame) : '—'} | ${b ? f(b.insert) : '—'} | ${b ? f(b.delete) : '—'} | ${b ? f(b.move) : '—'} | ${b ? f(b.moveBack) : '—'} |`)
  }
}
const errs = rows.filter((x) => x.test === 'errors')
if (errs.length) out.push('\n页面报错：\n' + errs.map((e) => `- ${AP[e.ap]} ${e.n} 页 CPU×${e.cpu}：${e.errs.join('；')}`).join('\n'))
console.log(out.join('\n'))
