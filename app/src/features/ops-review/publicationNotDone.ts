/**
 * 发布接口用 5xx 答、但在动手之前就退回的错误码（BUB-630，给 writeOutcome 的 notDone）。加新的之前先在服务器代码里确认。
 * - MEMORY_BUSY：runPromotionWorker.mjs 在占发布槽位、登记操作之前等内存，等不到就退回。
 * - COMPATIBILITY_REJECTED：发布进程还没启动，或启动后在写入之前核验没过；操作已记为「已拒绝」。
 */
export const PUBLICATION_NOT_DONE_CODES = [
  'IMPORT_REVIEW_PROMOTION_MEMORY_BUSY',
  'IMPORT_REVIEW_PUBLICATION_COMPATIBILITY_REJECTED',
] as const
