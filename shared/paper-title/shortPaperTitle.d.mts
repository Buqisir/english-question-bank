export function shortPaperTitle(paperId: string, paperTitle: string): string
/** 总能给学生看的卷名：没有卷名原文时按卷号写年份和类别，不给卷号。 */
export function paperName(paperId: string, paperTitle?: string | null): string
