/**
 * 「我的错题」的地址。以后错题是全题型一页（题本收所有题型，个人空间三期），所以用不带 listening 的
 * 通用地址 ?view=mistakes，听力只是页里的一个分区（听力题本规划 D，2026-12-10）。
 * 单独一个文件，首页包不用带上题本的接口代码。
 */
export const MISTAKES_VIEW = 'mistakes'

/** 旧地址：「我的错题」曾借题本的地址打开（notebookId = mistakes），打开时换成新地址。 */
export const MISTAKES_NOTEBOOK_ID = 'mistakes'

/** open：打开后直接点开这一道（整卷页「记错题」后的「去听一遍」）。 */
export function mistakesHref(open?: { paperId: string; questionId: string }) {
  return `?${new URLSearchParams({ view: MISTAKES_VIEW, ...open })}`
}
