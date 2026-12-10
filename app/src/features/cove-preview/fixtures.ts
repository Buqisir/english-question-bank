/**
 * 小海湾组件预览的假数据（K2，2026-12-10）。K1 的 GET /api/my-space/keepsakes 落地后，
 * 真页面（个人空间 ?section=cove，归 K1）换真数据，这个预览页和本文件一起删掉。
 * 形状照 K1 接口草案：{ coveSeed, today, items: [{ id, kind, occurredAt, day, detail }] }，按时间倒序。
 */
import { keepsakeDay } from '../../../../shared/keepsakes/keepsakes.mjs'

export type PreviewKeepsake = { id: string; kind: string; occurredAt: string; day: string; text: string }

const ENTRIES: [id: string, kind: string, daysAgo: number, text: string][] = [
  ['k10', 'flower', 0, '你评价了 2024 全国新课标 II 卷。'],
  ['k9', 'flower', 2, '你评价了 2024 北京卷。'],
  ['k8', 'clam', 5, '2022 全国乙卷听力第 14 题，上周做错，这天做对了。'],
  ['k7', 'starfish', 7, '你分享的「定语从句 12 篇」第一次被别人拿去用。'],
  ['k6', 'flower', 9, '你评价了 2025 太原二模。'],
  ['k12', 'kelp', 12, '（二期才有的学期巨藻：画面里应该安静跳过）'],
  ['k5', 'flower', 14, '你评价了 2025 广州一模。'],
  ['k4', 'scallop', 20, '你指出 2024 全国甲卷阅读 B 篇第 3 段的一处错字。已按你说的改了。'],
  ['k3', 'flower', 24, '你评价了 2024 浙江 1 月卷。'],
  ['k2', 'flower', 28, '你评价了 2023 新高考 I 卷，说它值得做。'],
  ['k1', 'stone', 38, '第一次来个人空间。'],
]

export function previewKeepsakes(now: Date, timeZone: string): PreviewKeepsake[] {
  return ENTRIES.map(([id, kind, daysAgo, text]) => {
    const at = new Date(now.getTime() - daysAgo * 864e5)
    return { id, kind, occurredAt: at.toISOString(), day: keepsakeDay(at, timeZone) ?? '', text }
  })
}

export const PREVIEW_COVE_SEED = 'preview-cove'
export const PREVIEW_FRESH_IDS = ['k10']
