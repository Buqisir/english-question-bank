/**
 * 首页行上的卷名（首页改版，2026-12-23）。和卷行一样先去套话（paperShortName），再去掉「2025-2026学年第二学期」；
 * 卷名里自己写了年份（「2026届」「2026年4月」）时不再在前面补一个年份，免得一行里两个年份还对不上
 * （行首 2025、卷名 2026届）。完整卷名留给 title。纯函数，不碰 React。
 */
import { paperHeadline } from './paperHeadline.ts'
import { shortPaperName } from './paperShortName.ts'

const SCHOOL_YEAR = /(?:20)?\d{2}\s*[-—–~～]\s*(?:20)?\d{2}\s*学年(?:度)?\s*(?:第?[一二上下]\s*学期)?/g

export function homePaperName(paperName: string, region: string | null | undefined, year: number | null): { year: number | null; name: string } {
  const headline = paperHeadline(paperName, region, year)
  const short = shortPaperName(headline) || headline
  const name = short.replace(SCHOOL_YEAR, ' ').replace(/\s+/g, ' ').trim() || short
  return { year: year && !/20\d{2}/.test(name) ? year : null, name }
}

/** 「2024 新课标I卷」 */
export function homePaperOrigin(paperName: string, region: string | null | undefined, year: number | null): string {
  const paper = homePaperName(paperName, region, year)
  return paper.year ? `${paper.year} ${paper.name}` : paper.name
}
