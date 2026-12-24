// Everything that can still change the text of a paper is settled before the second round is handed
// out (BUB-667). On the 2026-12-23 pilot the summaries were written, then three paragraphs were
// joined and one blank changed, and the summaries were written again; and after-proofread stopped
// five times, one question at a time.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { checkGoldenText } from '../../shared/paper-qa/goldenText.mjs'
import { enumerateSpellingTargets } from '../../server/paper-import/spellingReview.mjs'
import { lineWrapWalkRows } from './detect-line-wrap-splits.mjs'
import { dataQaIssues, isDecided, issueKey } from './lib-paper-qa.mjs'
import { overwrittenLines } from './lib-line-restore.mjs'
import { blockItem } from './lib-structure-repair.mjs'

// The writing box (G1/G2) has its own stop with its own way out; an answer's capital letter (A1) is
// the Owner's to correct and changes no passage. Both keep their check at finish as well.
const ELSEWHERE = /^(?:G1|G2|A1)\./u
// A split is a candidate for the finished paper, but here it decides what the writers read.
const SPLIT = /^(?:S1|S2)\./u
// Quotes, dashes, spacing and stray characters read the same here as on the page. Gloss brackets and
// headings (T4, T5) get their spacing when the page is rendered, so only finish can judge them.
const AS_PRINTED = /^T[1236]\./u

/** Open findings on the text as it stands after the spelling review. */
export function textGateIssues({ paperDir, materialization, paragraphJoins = [], decisions = new Map(), words }) {
  const read = name => JSON.parse(readFileSync(path.join(paperDir, 'materialization', name), 'utf8'))
  const sources = { evidence: read('nck1-ocr-source-evidence-v1.json'), confirmation: read('nck1-ocr-source-confirmation-v1.json') }
  const blocks = new Map(materialization.groups.flatMap(group => (group.blocks ?? []).map(block => [block.blockId, { group, block }])))
  const lineWraps = lineWrapWalkRows(paperDir)
  const wanted = issue => !ELSEWHERE.test(issue.ruleId) && (issue.level === 'fail' || SPLIT.test(issue.ruleId))
  const issues = dataQaIssues(materialization, { ...(words ? { words } : {}), paragraphJoins, lineWraps, overwritten: overwrittenLines(sources) }).filter(wanted)
  // The key is the one finish computes for the products, so one decision serves both.
  for (const text of new Set(enumerateSpellingTargets(materialization).map(({ before }) => before))) {
    for (const finding of checkGoldenText(text, { pairQuotes: false })) {
      if (finding.level !== 'fail' || !AS_PRINTED.test(finding.ruleId)) continue
      const key = issueKey(finding, text)
      if (!issues.some(issue => issue.key === key)) issues.push({ key, ruleId: finding.ruleId, level: 'fail', message: finding.message, excerpt: finding.excerpt })
    }
  }
  return issues.filter(issue => !isDecided(issue, decisions)).map(issue => {
    const pair = issue.blockIds?.map(blockId => blocks.get(blockId))
    if (!pair) return issue
    const [upper, lower] = pair.map(entry => entry.block)
    const crossPage = upper.source?.page !== lower.source?.page
    const items = pair.map(entry => blockItem(sources, entry.block)?.item.itemId)
    return { ...issue, groupId: pair[0].group.groupId, crossPage, items: items.every(Boolean) ? items : null }
  })
}

export function textGateMessage(issues, { paperId, decisionsFile, drafts }) {
  const lines = issues.map(issue => {
    // Nothing is published yet: the repair the walk names is not the way here.
    const head = `- ${issue.ruleId}　${issue.blockIds ? issue.message.split('；')[0] : issue.message}\n  ${issue.excerpt}\n  key: ${issue.key}`
    if (!issue.blockIds) return head
    if (issue.crossPage && issue.items) {
      return `${head}\n  是同一段：node scripts/import-pipeline/paragraph-join.mjs plan ${paperId} --group ${issue.groupId} --items ${issue.items.join(',')} --reason "<原页依据>" --output <新计划.json>，`
        + `\n  再 node scripts/import-pipeline/paragraph-join.mjs apply ${paperId} --plan <新计划.json> --agent-confirmed`
    }
    return `${head}\n  是同一段：在 ${drafts} 把两行并成一条，用 --redo-from compile 重跑`
  })
  return `正文还有 ${issues.length} 处没定，定完才派第二轮。逐条对照原页：\n${lines.join('\n')}\n`
    + `写错的字在 ${drafts} 改，用 --redo-from compile 重跑；原页就是现在这样的，在 ${decisionsFile} 用上面的 key 写 source-as-is 和理由。`
}

// The one command that resumes after every item of a combined stop is handled. An item that names no
// command leaves the choice to the Agent, as it does alone.
export function combineResume(resumes, order) {
  if (resumes.some(resume => !resume)) return null
  const [head] = resumes[0].split(/\s--/u)
  const options = new Map()
  for (const resume of resumes) {
    for (const part of resume.slice(head.length).split(/\s--/u).filter(Boolean)) {
      const [name, ...value] = part.trim().replace(/^--/u, '').split(/\s+/u)
      const text = value.join(' ')
      const earlier = name !== 'redo-from' || !options.has(name) || order.indexOf(text) < order.indexOf(options.get(name))
      if (earlier) options.set(name, text)
    }
  }
  return [head, ...[...options].map(([name, value]) => `--${name}${value ? ` ${value}` : ''}`)].join(' ')
}

/** One stop for all of `stops`; a single one keeps its own words. `unchecked`: what could not be looked at yet. */
export function combineStops(stops, { unchecked = [], order }) {
  const later = unchecked.length ? `\n还没查到（要等上面的处理完）：${unchecked.join('；')}` : ''
  if (stops.length === 1) return { message: `${stops[0].message}${later}`, details: stops[0].details }
  const resume = combineResume(stops.map(stop => stop.details.resume), order)
  const message = `一次列全，共 ${stops.length} 项，按顺序处理，全部处理完再续跑一次：\n\n${
    stops.map((stop, index) => `【${index + 1}】${stop.message}`).join('\n\n')}\n\n${
    resume ? `全部处理完运行：${resume}\n改过校对底稿或题图框，或哪一项写明要 --redo-from 的，这条命令只带其中最早的一个 --redo-from（改底稿是 --redo-from compile，原来带着别的就换掉）；其他各项里的续跑命令不用单独跑。` : '有的项要改校对底稿或重做前面的步骤，按那一项写的命令续跑。'}${later}`
  return { message, details: { stops: stops.map(({ message, details }) => ({ message, ...details, resume: undefined })), resume: resume ?? undefined } }
}
