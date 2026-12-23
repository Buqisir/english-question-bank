// 小海湾清单的文字（人文关怀 K1）。全部是模板加变量，运行时不调模型；组件里不散写中文。
// 每行是一句完整的话，带日期和物件名（读屏的正身）。不写数量、不写「还差什么」、不引导去刷（八条底线）。
import type { KeepsakeKind } from '../../../../shared/keepsakes/keepsakes.mjs'
import type { Keepsake } from './coveApi.ts'
import { reportPaperTitle } from '../member-reports/memberReportsApi.ts'

export const coveCopy = {
  pageTitle: '小海湾',
  intro: '坡上的花会自己慢慢长。点一株，凑近看看。',
  plantsTitle: '坡上的花',
  listTitle: '记下来的事',
  loading: '正在读取小海湾',
  retry: '重试',
  empty: '这里还空着。',
  older: '看更早的',
  openPaper: '回到这份卷',
} as const

/** 有自己一行字的事。听力、生词、题本、组卷、字帖这些常做的，还有长在画里的昙花、四叶草、海石竹，只在坡上的花里写，不逐条列。 */
export const KEEPSAKE_NAME: Partial<Record<KeepsakeKind, string>> = {
  stone: '石头',
  flower: '评价',
  scallop: '扇贝',
  starfish: '海星',
  clam: '敲开的蛤',
  kelp: '巨藻',
  whale: '鲸',
}

/** 'YYYY-MM-DD' → 「12 月 10 日」；不是今年的带上年份。 */
export function coveDate(day: string | null | undefined, today: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(day ?? '')
  if (!match) return ''
  const [, year, month, date] = match
  const text = `${Number(month)} 月 ${Number(date)} 日`
  return year === today.slice(0, 4) ? text : `${year} 年 ${text}`
}

function where(item: Keepsake): string {
  // 卷名一律短写并加「」，后面紧跟位置不留空格：「2024 全国甲卷」阅读 B 篇第 3 题。
  const title = item.detail.paperTitle ? `「${reportPaperTitle(item.detail.paperTitle)}」` : ''
  const label = item.detail.label ?? ''
  return title || label ? `${title}${label}` : '一道题'
}

/** 一行的正文（不含日期和物件名）。 */
export function keepsakeSentence(item: Keepsake, today: string): string {
  switch (item.kind) {
    case 'stone':
      return '你第一次来到个人空间。这块石头是你的。'
    case 'flower':
      return `你评价了${where(item)}。`
    case 'scallop': {
      const fixed = item.followUp?.kind === 'fixed'
        ? `${coveDate(item.followUp.day, today) || '后来'}已按你说的改了。`
        : ''
      return `你指出了${where(item)}的一处问题。${fixed}`
    }
    case 'starfish':
      return '你分享的题集第一次被别人拿去用了。'
    case 'clam':
      return `${where(item)}之前做错过，这次做对了。`
    case 'kelp':
      return '一个学期过去了。'
    case 'whale':
      return `你读了${item.detail.paperTitle ? where({ ...item, detail: { paperTitle: item.detail.paperTitle } }) : '一份卷子'}里一篇写海洋动物的文章。海上来了一头鲸。`
    default:
      return ''
  }
}
