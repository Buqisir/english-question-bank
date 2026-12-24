// 改进日志（BUB-639，Owner 2026-12-23 选「三样都存」）：查词结果、草稿卷删篇、页面报错和卡顿，拿来改产品。
// 读取只走服务器上的只读脚本 scripts/improvement-log/export.mjs，没有网页接口。
//
// 隐私：用户里有未成年学生。不记账号、IP、分享码、草稿卷和题本的编号、题目正文，只记账号类型；字段都是下面写死的
// 白名单，多余的一律不留。180 天后删，不进 scripts/backup-to-r2.sh，文件只有服务账号可读。
// 总开关 QUESTION_BANK_IMPROVEMENT_LOG=off：三样都不写，页面发来第一批后也会停（见 clientLog.mjs）。
// 任何一步出错都只警告，不影响查词、删篇和页面。
import { isPastedEnglish } from '../../shared/search-log/pasted.mjs'
import { createDailyJsonLog } from '../search/dailyJsonLog.mjs'
import { maskPersonalText, searchLogAccountType } from '../search/searchQueryLog.mjs'

export const LOOKUP_WORD_MAX_CHARS = 64
// 没登录也能写页面报错，所以每样每天最多 5 MB，180 天最多约 2.7 GB。
export const IMPROVEMENT_LOG_MAX_DAILY_BYTES = 5_000_000
const PAPER_ID = /^paper-[a-z0-9-]{1,120}$/
const GROUP_ID = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,199}$/
// 只在内存里记最近这么多份草稿卷上次导出的样子；挤掉了或重启后，同一份再导出会多记一条。
const PRINTED_DRAFTS_KEPT = 2000
const ERROR_CODE = /^[A-Z][A-Z0-9_]{0,59}$/
const LOOKUP_RESULTS = new Set(['found', 'ambiguous', 'not-found', 'error'])

export const readPaperId = value => (typeof value === 'string' && PAPER_ID.test(value) ? value : null)

/** 没登录记 guest；本机免登录模式和 Agent 一样记 agent（口径同 searchLogAccountType）。 */
export function improvementAccountType({ session, authMode }) {
  return !session && authMode === 'enforced' ? 'guest' : searchLogAccountType(session)
}

/** 查词的一条。选了一整段英文的只记 long，不记原文；卷号只在没查到、出错时留，用来回卷面找原因。 */
export function lookupEntry({ from, word, result, code, paperId }) {
  const text = typeof word === 'string' ? word.replace(/\s+/g, ' ').trim() : ''
  if (!text) return null
  const failed = result === 'not-found' || result === 'error'
  const paper = failed ? readPaperId(paperId) : null
  return {
    from: from === 'paper' ? 'paper' : 'other',
    ...(isPastedEnglish(text) ? { long: true } : { word: maskPersonalText(text).slice(0, LOOKUP_WORD_MAX_CHARS) }),
    result: LOOKUP_RESULTS.has(result) ? result : 'error',
    ...(result === 'error' && ERROR_CODE.test(code || '') ? { code } : {}),
    ...(paper ? { paperId: paper } : {}),
  }
}

export function createImprovementLog({ dir, enabled = true, retentionDays = 180, maxDailyBytes = IMPROVEMENT_LOG_MAX_DAILY_BYTES, now = () => new Date(), warn = console.warn }) {
  const open = prefix => createDailyJsonLog({ dir, prefix, retentionDays, mode: 0o600, maxDailyBytes, now, warn })
  const logs = { lookups: open('lookups'), draftItems: open('draft-items'), client: open('client-events') }

  const lastPrinted = new Map()

  // build 返回一条或 null（不记）。
  const write = (log, context, build) => {
    if (!enabled) return Promise.resolve(false)
    try {
      const entry = build()
      return entry ? log.append(() => ({ accountType: improvementAccountType(context), ...entry })) : Promise.resolve(false)
    } catch (error) {
      warn(`[improvement-log] 没记上：${error?.message || error}`)
      return Promise.resolve(false)
    }
  }
  // 查词和草稿卷的几条只留到小时，不能按时间和用户库里的生词本、草稿卷对上（页面报错留精确时间，查故障要和服务器日志对）。printed 那几篇的组合本身仍可能和用户库对上：
  // 只有能同时读服务器日志和用户库的人做得到。
  const hour = () => `${now().toISOString().slice(0, 13)}:00:00.000Z`

  return {
    dir,
    enabled,
    /** 关了开关也照样按期删旧文件。 */
    startRetention: () => Promise.all(Object.values(logs).map(log => log.startRetention())),
    lookup: (context, input) => write(logs.lookups, context, () => {
      const entry = lookupEntry(input)
      return entry && { time: hour(), ...entry }
    }),
    /** event：removed 删篇；restored 撤销删篇。读数时两条抵消。 */
    draftItem: (context, event, groupId) => write(logs.draftItems, context,
      () => (GROUP_ID.test(groupId || '') ? { time: hour(), event, groupId } : null)),
    /** 导出成功那一刻是哪几篇、几个内容块。没改过又导一次（学生卷、答案各下一次）不重复记；草稿卷编号只留在内存里比对。 */
    draftPrinted: (context, draftPaper) => write(logs.draftItems, context, () => {
      const groupIds = (draftPaper?.items || []).map(item => item.groupId).filter(groupId => GROUP_ID.test(groupId || ''))
      const blocks = draftPaper?.blocks?.length || 0
      const composition = JSON.stringify([groupIds, blocks])
      if (!groupIds.length && !blocks) return null
      if (lastPrinted.get(draftPaper.id) === composition) return null
      lastPrinted.delete(draftPaper.id)
      lastPrinted.set(draftPaper.id, composition)
      if (lastPrinted.size > PRINTED_DRAFTS_KEPT) lastPrinted.delete(lastPrinted.keys().next().value)
      return { time: hour(), event: 'printed', groupIds, blocks }
    }),
    clientEvents: (context, entries) => Promise.all(entries.map(entry => write(logs.client, context, () => entry))),
  }
}
