// 成员纠错（社区共建 C3，T3，2026-12-10）：页面用到的接口。服务器在 server/community/reportRoutes.mjs。
import { requestJson } from '../../services/httpClient.ts'
import { shortPaperName } from '../../concierge/paperShortName.ts'
import { timeZoneHeaders } from '../cove/coveApi.ts'

export type MemberReportKind = 'answer' | 'text' | 'audio' | 'layout' | 'analysis'
export type MemberReportPart = 'stem' | 'option' | 'passage' | 'transcript' | 'answer' | 'analysis' | 'other'

export type MemberReportLocation = {
  part?: MemberReportPart
  option?: string
  quote?: string
  suggestedAnswer?: string
  seconds?: number
  view?: string
  viewportWidth?: number
}

export type MemberReportInput = {
  paperId: string
  groupId: string
  questionId: string | null
  kind: MemberReportKind
  location: MemberReportLocation
  note: string
  /** 给报告人自己看的一句「哪份卷第几题」，回音里用。 */
  label: string
  /** label 开头那段短卷名（小海湾清单把它单独加「」）；可省。 */
  paperTitle?: string
}

export type MemberReportEcho = {
  id: string
  paperId: string
  groupId: string
  questionId: string | null
  kind: MemberReportKind
  label: string
  outcome: 'fixed' | 'changed' | 'declined'
  resolvedAt: string
}

const JSON_POST = { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' } } as const

export function submitMemberReport(input: MemberReportInput) {
  // keepsake：只在服务器真的递了一枚扇贝时有（同日同卷只一枚，合并进已有报告的不递），致谢里据此加「收进小海湾了」。
  return requestJson<{ id: string; merged: boolean; keepsake?: { kind: 'scallop' } | null }>('/api/community/reports', {
    ...JSON_POST, headers: { ...JSON_POST.headers, ...timeZoneHeaders() }, body: JSON.stringify(input),
  })
}

export function readMemberReportEchoes(signal?: AbortSignal) {
  return requestJson<{ echoes: MemberReportEcho[] }>('/api/community/reports/echoes', { cache: 'no-store', signal })
}

export function markMemberReportEchoesSeen(ids: string[]) {
  return requestJson<{ changed: number }>('/api/community/reports/echoes/seen', { ...JSON_POST, body: JSON.stringify({ ids }) })
}

export function readPaperThanks(paperId: string, signal?: AbortSignal) {
  return requestJson<{ paperId: string; reporters: number }>(
    `/api/community/papers/${encodeURIComponent(paperId)}/thanks`, { cache: 'no-store', signal })
}

export const MEMBER_REPORT_KIND_LABEL: Record<MemberReportKind, string> = {
  answer: '答案有误',
  text: '文字有错',
  audio: '录音问题',
  layout: '排版问题',
  analysis: '解析有误',
}

/**
 * 个人空间「正在做的」里那一行回音。同一天有结果的并成一行，更早的等这一行看过了再来。
 * 不评价报告人对错，语气平和（规划线程 2026-12-10）。changed：新版本里找不到当初引用的原文，不能说是按报告改的。
 */
export function memberReportEchoRow(echoes: readonly MemberReportEcho[]) {
  const [latest] = echoes
  if (!latest) return null
  const day = (echo: MemberReportEcho) => new Date(echo.resolvedAt).toDateString()
  const rows = echoes.filter(echo => day(echo) === day(latest))
  const count = (outcome: MemberReportEcho['outcome']) => rows.filter(echo => echo.outcome === outcome).length
  const [fixed, changed, declined] = [count('fixed'), count('changed'), count('declined')]
  const label = latest.label || '这道题'
  if (rows.length === 1) {
    const title = fixed ? '你报告的问题已修正' : changed ? '你报告的原文已更新，请再看一眼' : '你报告的地方核对过，原文如此'
    return { rows, title, meta: label }
  }
  if (fixed === rows.length) return { rows, title: `你报告的 ${fixed} 处已修正`, meta: `${label} · 还有 ${fixed - 1} 处` }
  const meta = [fixed && `${fixed} 处已修正`, changed && `${changed} 处原文已更新`, declined && `${declined} 处核对过，原文如此`].filter(Boolean).join('；')
  return { rows, title: `你报告的 ${rows.length} 处有结果了`, meta }
}

/** 「2024 全国甲卷第 23 题」：回音和致谢卡上那一句。没选题就是整组。 */
export function reportLabel(target: { paperTitle: string; groupTitle: string; questions: { questionId: string; questionNo: string | number }[] }, questionId: string | null) {
  const question = target.questions.find(entry => entry.questionId === questionId)
  return question ? `${target.paperTitle} 第 ${question.questionNo} 题` : `${target.paperTitle} ${target.groupTitle}`
}

/** 回音和致谢卡上用的短卷名：「2026年普通高等学校招生全国统一考试（全国I卷）英语学科试题卷」→「2026 全国I卷」。 */
export function reportPaperTitle(fullTitle: string) {
  const match = /^\s*((?:19|20)\d{2})\s*年?\s*/.exec(fullTitle)
  const rest = match ? fullTitle.slice(match[0].length) : fullTitle
  const short = shortPaperName(rest) || fullTitle.trim()
  return match ? `${match[1]} ${short}` : short
}
