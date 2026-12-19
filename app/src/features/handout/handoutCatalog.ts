// 讲义台块的种类、名字和插入菜单（斜杠菜单、「+ 构件」、手机插入共用）。
import type { HandoutBlockType } from '../../../../shared/handout/handoutRecipe.mjs'

export type HandoutKind =
  | 'h1' | 'h2' | 'text' | 'bullet' | 'number'
  | 'kbox' | 'caution' | 'panel' | 'example' | 'table' | 'writing' | 'res'

export const KIND_NAMES: Record<HandoutKind | 'float', string> = {
  h1: '大标题', h2: '小标题', text: '正文', bullet: '圆点列表', number: '编号列表',
  kbox: '知识框', caution: '易错提醒', panel: '色块面板', example: '例题卡', table: '表格', writing: '书写区', res: '站内资源',
  float: '文本框',
}

/** 结构栏里的短名（4 字以内）。 */
export const KIND_SHORT: Record<HandoutKind, string> = {
  h1: '大标题', h2: '小标题', text: '正文', bullet: '列表', number: '列表',
  kbox: '知识框', caution: '易错', panel: '色块', example: '例题卡', table: '表格', writing: '书写区', res: '资源',
}

export const TEXT_KINDS: readonly HandoutKind[] = ['h1', 'h2', 'text', 'bullet', 'number']

export type InsertKey = HandoutKind | 'pair' | 'float'

export type InsertItem = { key: InsertKey; label: string; hint: string; words: string }

/** 插入菜单的项。words：斜杠后面打字筛选用（拼音首字母和英文）。 */
export const INSERT_ITEMS: readonly InsertItem[] = [
  // 常用五样（「加」第一层、斜杠菜单里排在站内题后面）
  { key: 'text', label: '正文', hint: '一段字', words: 'zw text p' },
  { key: 'h2', label: '小标题', hint: '一、二、三', words: 'xbt h2 heading' },
  { key: 'kbox', label: '知识框', hint: '要记住的规则', words: 'zsk box rule' },
  { key: 'example', label: '例题卡', hint: '题面加解析', words: 'ltk example' },
  { key: 'writing', label: '书写区', hint: '留给学生写', words: 'sxq writing lines' },
  // 更多构件
  { key: 'h1', label: '大标题', hint: '一讲的题目', words: 'dbt h1 title' },
  { key: 'bullet', label: '圆点列表', hint: '• 一条一条', words: 'ydlb list ul bullet' },
  { key: 'number', label: '编号列表', hint: '1. 2. 3.', words: 'bhlb list ol number' },
  { key: 'caution', label: '易错提醒', hint: '最容易错的地方', words: 'yctx caution warn' },
  { key: 'table', label: '表格', hint: '三列三行起', words: 'bg table' },
  { key: 'panel', label: '色块面板', hint: '一句话记住', words: 'skmb panel' },
  { key: 'pair', label: '半宽并排', hint: '两块左右放', words: 'bkbp half pair' },
  { key: 'float', label: '文本框', hint: '浮在纸上，可拖', words: 'wbk float note' },
]

/** 「加」第一层的常用构件数（INSERT_ITEMS 的前几项）。 */
export const COMMON_INSERT_COUNT = 5

/** 站内的题（「加」和斜杠菜单最前面）：打开右边站内资源的对应一栏。 */
export type SiteKey = 'group' | 'blank' | 'words'
export const SITE_ITEMS: readonly { key: `site-${SiteKey}`; tab: SiteKey; label: string; hint: string; words: string }[] = [
  { key: 'site-group', tab: 'group', label: '题组', hint: '站内真题，带答案解析', words: 'tz group reading' },
  { key: 'site-blank', tab: 'blank', label: '单句语法填空', hint: '按考点挑题', words: 'dj yf grammar blank' },
  { key: 'site-words', tab: 'words', label: '本篇生词', hint: '按卷挑词', words: 'bpsc words vocab' },
]

export function filterInsertItems(query: string): readonly { key: string; label: string; hint: string; words: string }[] {
  const q = query.trim().toLowerCase()
  const all = [...SITE_ITEMS, ...INSERT_ITEMS]
  if (!q) return all
  return all.filter(item => item.label.includes(q) || item.words.split(' ').some(word => word.startsWith(q)))
}

export function typeOfKind(kind: HandoutKind): HandoutBlockType {
  if (kind === 'h1' || kind === 'h2') return 'heading'
  if (kind === 'text' || kind === 'bullet' || kind === 'number') return 'text'
  if (kind === 'kbox' || kind === 'caution' || kind === 'panel') return 'box'
  return kind
}

/** 空文字块有光标时的灰字提示。 */
export const TEXT_PLACEHOLDER: Partial<Record<HandoutKind, string>> = {
  h1: '讲义标题', h2: '小标题', text: '写正文，打 / 插入构件', bullet: '列表的一条', number: '列表的一条',
}

/** 构件各栏空着时的灰字提示（不进配方、不打印）。 */
export function fieldPlaceholder(kind: HandoutKind, key: string): string {
  if (key.startsWith('c')) return key.startsWith('c0-') ? '表头' : ''
  const table: Partial<Record<HandoutKind, Record<string, string>>> = {
    kbox: { title: '标题，如：非谓语作定语', body: '写下这一讲要记住的规则' },
    caution: { title: '易错', body: '写下学生最容易错的地方' },
    panel: { title: '一句话记住', body: '把这一讲压成一句话' },
    example: { label: '例号', source: '出处，可不填', stem: '写题面', analysis: '写解析：为什么选这个' },
  }
  return table[kind]?.[key] ?? ''
}
