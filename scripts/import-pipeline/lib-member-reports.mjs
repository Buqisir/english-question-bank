// 成员纠错 → 走查行（社区共建 T3，2026-12-10；和「导题后自动走查并返修」线程约定）。
// 收件箱接口按「卷 → 题组 → 题 → 类型」归拢好；这里把每一组转成一条走查行，交 repair-from-walk。
// 分派（交 Owner 还是派返修）在走查线程那边按 ruleId 定：answer / layout 交 Owner，text / analysis / audio 派返修。
export const MEMBER_REPORT_RULE_PREFIX = 'M1.member-'

function excerptOf(reports) {
  const quote = reports.find(report => report.location?.quote)?.location.quote
  const note = reports.find(report => report.note)?.note
  return [...(quote || note || '')].slice(0, 60).join('')
}

/** items：GET /api/import-agent-member-reports 的 items。返回走查行，报告人多的在前（接口已排好）。 */
export function memberReportRows(items) {
  if (!Array.isArray(items)) throw new TypeError('memberReportRows: items must be an array')
  return items.map(item => {
    const reports = Array.isArray(item.reports) ? item.reports : []
    return {
      ruleId: `${MEMBER_REPORT_RULE_PREFIX}${item.kind}`,
      level: 'candidate',
      source: 'member',
      paperId: item.paperId,
      groupId: item.groupId,
      questionId: item.questionId ?? null,
      excerpt: excerptOf(reports),
      detail: {
        reportIds: reports.map(report => report.id),
        reporters: item.reporters,
        // 每位报告人的位置和说明分开留着；sourceAssetVersion 是报告时的线上版本，可以和当前版本直接比较。
        locations: reports.map(report => report.location ?? {}),
        notes: reports.map(report => report.note).filter(Boolean),
        sourceAssetVersions: [...new Set(reports.map(report => report.sourceAssetVersion))].sort((a, b) => a - b),
      },
    }
  })
}
