/**
 * 每页自己的标签名（BUB-803）：「卷名 · 獭石」「生词本 · 獭石」，首页是「獭石 · 英语题库」。
 * 换页的地方（App）按地址给页名；打开了一样具体东西的页（一套卷、一篇题组、一个词）用 usePageName 换成那样东西的名字，
 * 离开时自动退回页名。别处不直接写 document.title（scripts/verify-site-basics.mjs 守着）。
 */
import { useLayoutEffect } from 'react'

export const SITE_TITLE = '獭石 · 英语题库'

const PAGE_TITLES: Record<string, string> = {
  admin: '管理',
  browse: '浏览全部试卷',
  detail: '题组详情',
  deck: '做课件',
  'paper-browse': '整卷',
  // 卷名没到之前不写「本卷」，到了由页面换成「卷名 · 本卷词汇」。
  'paper-vocabulary': '词汇',
  'draft-paper': '草稿卷',
  'my-space': '个人空间',
  mistakes: '我的错题',
  'listening-notebook': '听力题本',
  'listening-today': '今日听力',
  'listening-replay': '连着听',
  'vocabulary-notebook': '生词本',
  'word-review': '复习',
  'vocabulary-review': '过生词',
  'vocabulary-dictation-workbench': '单词复习',
  'vocabulary-practice': '趣味练习',
  word: '獭獭词典',
  'word-frequency': '真题词频',
  'grammar-points': '语法考点',
  textbook: '教材单元',
  copybook: '字帖',
  'ops-review': '试卷审核',
  login: '登录',
  'vocabulary-listen': '听单词',
  'vocabulary-dictation': '单词听写',
  'listening-dictation': '听句填词',
  'listening-dictation-play': '听句填词',
  'listening-notebook-share': '听力题本',
}

const SPACE_SECTION_TITLES: Record<string, string> = {
  files: 'PDF 文件柜',
  drafts: '草稿卷列表',
  copybooks: '字帖',
  cove: '小海湾',
  'listening-notebooks': '听力题本',
}

/** 这一页的页名；首页、不认识的页是 null（用站名）。 */
export function pageTitleOf(view: string | null, spaceSection: string | null = null): string | null {
  if (view === null) return null
  if (view === 'my-space' && spaceSection) return SPACE_SECTION_TITLES[spaceSection] ?? PAGE_TITLES[view]
  return PAGE_TITLES[view] ?? null
}

export function formatDocumentTitle(name: string | null | undefined): string {
  const clean = name?.trim().replace(/\s+/g, ' ')
  return clean ? `${clean} · 獭石` : SITE_TITLE
}

let pageTitle: string | null = null
// 页面给的具体名字。换页时新旧两页可能同时挂着一拍，所以各记各的，取最后登记的那个。
const names = new Map<symbol, string>()

function write() {
  document.title = formatDocumentTitle([...names.values()].at(-1) ?? pageTitle)
}

/** 换页的地方调用：这一页的页名。 */
export function setPageTitle(title: string | null): void {
  pageTitle = title
  write()
}

/** 页面打开了具体的一样东西时调用；还没取到名字传空，先用页名。 */
export function usePageName(name: string | null | undefined): void {
  useLayoutEffect(() => {
    if (!name) return
    const id = Symbol()
    names.set(id, name)
    write()
    return () => {
      names.delete(id)
      write()
    }
  }, [name])
}
