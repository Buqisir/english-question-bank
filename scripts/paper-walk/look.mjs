// The Agent's look at the walk's screenshots (BUB-627, Owner 2026-12-23 「三样都加」). The walk takes the
// pictures and lists them in look-request.json; an Agent opens every one and writes look-result.json;
// walk-report.mjs merges it. Until then the part 「Agent 看截图」 has not run and the walk is no pass.
// Pure functions, no I/O.
import { createHash } from 'node:crypto'
import { digestJson } from '../../shared/paper-canonical/stable.mjs'

export const LOOK_REQUEST_FILE = 'look-request.json'
export const LOOK_RESULT_FILE = 'look-result.json'

// What to look for, by kind of picture. Display only: whether an answer or a lecture is right is not asked.
const ASK = {
  figure: '题图或图形块：清不清楚，有没有裁掉一块，图里的字读不读得出，图和下面的文字有没有叠在一起',
  writing: '写作框：给定的称呼、开头句、落款在不在，落款是不是在框底，有没有字被挤出框',
  lecture: '解析栏：有没有内容，高亮是不是落在这道题该看的句子上，有没有字叠在一起或被截断（讲得对不对不用判）',
  sheet: 'PDF 总览：有没有空白页、只挂一两行的页、图或框跨页断开、字块叠在一起；看不清就用 pdftoppm -r 80 出那一页的大图再看',
}

/** @param {{ paperId: string, revisionId: string|null, shots: { file: string, kind: string, what: string }[], read: (file: string) => Buffer }} input */
export function lookRequest({ paperId, revisionId, shots, read }) {
  const items = shots.map(({ file, kind, what }, index) => ({ id: `s${index + 1}`, file, what, ask: ASK[kind], sha256: createHash('sha256').update(read(file)).digest('hex') }))
  const body = { schemaVersion: 'walk-look-request-v1', paperId, revisionId, items }
  return { ...body, requestDigest: digestJson(body),
    result: { file: LOOK_RESULT_FILE, shape: { requestDigest: '照抄上面的 requestDigest', items: { s1: { seen: '一句话写看到了什么', problems: [{ what: '哪里不对', scope: 'paper', level: 'fail' }] } } },
      scope: { paper: '只这张卷', site: '所有卷都会这样' }, level: { fail: '确定不对', candidate: '看不准' } } }
}

// The pictures of one walk for an Agent to open; also what the batch hands its own Agent.
export function walkLookItem({ request, dir }) {
  return { kind: 'inspect', label: '走查截图', tier: 'strong', files: request.items.map(({ file }) => `${dir}/${file}`),
    request: `${dir}/${LOOK_REQUEST_FILE}`, output: `${dir}/${LOOK_RESULT_FILE}`,
    prompt: `读 ${dir}/${LOOK_REQUEST_FILE}，逐张打开 items 里的图（和它在同一目录），按每张的 ask 看，按 result.shape 写（scope、level 只能取 result 里列的那两个词） ${dir}/${LOOK_RESULT_FILE}。每张都要写 seen 和 problems，没问题写空数组；没打开的图不要写。`
      + '写着「脚本已报出问题」的图，脚本报过的不用再写，只写另外看到的。看不清就标 candidate。讲得对不对、答案对不对不用判。' }
}

const failed = (reason) => ({ rows: [], parts: [{ part: 'look', status: 'failed', reason }] })

/** Request + result → the rows and the part entry the report takes. A result for other pictures does not count. */
export function applyLook({ request, result: readResult }) {
  if (!request?.items?.length) return failed('没有截到图')
  let result
  try { result = readResult() } catch { return failed(`${LOOK_RESULT_FILE} 不是合格的 JSON`) }
  if (!result) return failed('截图还没看')
  if (result.requestDigest !== request.requestDigest) return failed('看的是上一次的截图，要重看')
  const rows = []
  const unseen = []
  for (const item of request.items) {
    const entry = result.items?.[item.id]
    const problems = entry?.problems
    if (typeof entry?.seen !== 'string' || !entry.seen.trim() || !Array.isArray(problems)) { unseen.push(item.id); continue }
    for (const problem of problems) {
      if (typeof problem?.what !== 'string' || !problem.what.trim() || !['paper', 'site'].includes(problem.scope) || !['fail', 'candidate'].includes(problem.level)) { unseen.push(item.id); break }
      rows.push({ ruleId: problem.scope === 'site' ? 'V2.look-site' : 'V1.look-paper', level: problem.level, source: '截图', excerpt: `${item.what}：${problem.what.trim()}`, detail: { file: item.file } })
    }
  }
  // Findings already written down stay in the report even when some pictures are left.
  if (unseen.length) return { rows, parts: [{ part: 'look', status: 'failed', reason: `${unseen.join('、')} 没有写全 seen 和 problems` }] }
  return { rows, parts: [{ part: 'look', status: 'ran', reason: `${request.items.length} 张` }] }
}
